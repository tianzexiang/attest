import { request, type APIRequestContext } from 'playwright'
import type { EnvEntry, ProjectConfig } from '../types'

export interface HealthResult {
  ok: boolean
  status?: number
  body?: string
  code?: 'PROXY_UNAVAILABLE' | 'ENV_MISMATCH' | 'OK'
  message?: string
}

const DEFAULT_EXPECTED_STATUS = 200

/** Probes an environment entry's health; the entry carries URL, proxy, and expectation. */
export async function checkHealth(entry: EnvEntry): Promise<HealthResult> {
  const check = entry.health
  const url = check?.url ?? entry.url
  const proxy = entry.proxy || null

  let context: APIRequestContext | undefined
  try {
    context = await request.newContext({
      proxy: proxy ? { server: proxy, bypass: '<-loopback>' } : undefined,
      ignoreHTTPSErrors: true,
    })

    const response = await context.get(url)
    const status = response.status()
    const body = await response.text().catch(() => '')

    const expectedStatus = check?.expectStatus ?? DEFAULT_EXPECTED_STATUS
    if (status !== expectedStatus) {
      return {
        ok: false,
        code: 'ENV_MISMATCH',
        status,
        body,
        message: `${url} returned HTTP ${status}, expected ${expectedStatus}`,
      }
    }

    if (check?.expect !== undefined && !matchesExpectation(check.expect, body)) {
      return {
        ok: false,
        code: 'ENV_MISMATCH',
        status,
        body,
        message: `${url} body did not match expectation ${JSON.stringify(check.expect)}`,
      }
    }

    return {
      ok: true,
      code: 'OK',
      status,
      body,
      message: `${url} is healthy (HTTP ${status})`,
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      code: 'PROXY_UNAVAILABLE',
      message: proxy
        ? `cannot reach ${url} through proxy ${proxy}: ${detail}`
        : `cannot reach ${url}: ${detail}`,
    }
  } finally {
    await context?.dispose().catch(() => undefined)
  }
}

function matchesExpectation(expectation: string, body: string): boolean {
  const regex = asRegex(expectation)
  return regex ? regex.test(body) : body.includes(expectation)
}

function asRegex(value: string): RegExp | null {
  if (!value.startsWith('/')) {
    return null
  }
  const closingSlash = value.lastIndexOf('/')
  if (closingSlash <= 0) {
    return null
  }
  const pattern = value.slice(1, closingSlash)
  const flags = value.slice(closingSlash + 1)
  if (!/^[dgimsuvy]*$/.test(flags)) {
    return null
  }
  try {
    return new RegExp(pattern, flags)
  } catch {
    return null
  }
}

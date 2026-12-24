import { afterEach, describe, expect, it } from 'vitest'
import { checkHealth } from '../src/health/check'
import type { EnvEntry } from '../src/types'
import { startServer, type TestServer } from './helpers'

const servers: TestServer[] = []

async function serve(
  handler: Parameters<typeof startServer>[0],
): Promise<TestServer> {
  const server = await startServer(handler)
  servers.push(server)
  return server
}

function entryFor(url: string, extra: Partial<EnvEntry> = {}): EnvEntry {
  return { tier: 'test', url, proxy: null, ...extra }
}

function plainServer(status: number, body: string): Promise<TestServer> {
  return serve((_req, res) => {
    res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' })
    res.end(body)
  })
}

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()?.close()
  }
})

describe('checkHealth', () => {
  it('reports OK for a healthy endpoint', async () => {
    const server = await plainServer(200, 'healthy')
    const entry = entryFor(`${server.url}/health`, {
      health: { url: `${server.url}/health` },
    })

    const result = await checkHealth(entry)

    expect(result).toMatchObject({
      ok: true,
      code: 'OK',
      status: 200,
      body: 'healthy',
    })
  })

  it('falls back to the environment url when no health entry is configured', async () => {
    const server = await plainServer(200, 'healthy')
    const entry = entryFor(`${server.url}/health`)

    const result = await checkHealth(entry)

    expect(result.ok).toBe(true)
    expect(result.status).toBe(200)
  })

  it('reports ENV_MISMATCH when the status differs from the expectation', async () => {
    const server = await plainServer(500, 'broken')
    const entry = entryFor(`${server.url}/health`, {
      health: { url: `${server.url}/health`, expectStatus: 200 },
    })

    const result = await checkHealth(entry)

    expect(result).toMatchObject({ ok: false, code: 'ENV_MISMATCH', status: 500 })
    expect(result.message).toContain('500')
  })

  it('reports ENV_MISMATCH when the body does not contain the expected text', async () => {
    const server = await plainServer(200, 'degraded')
    const entry = entryFor(`${server.url}/health`, {
      health: { url: `${server.url}/health`, expect: 'ok' },
    })

    const result = await checkHealth(entry)

    expect(result).toMatchObject({ ok: false, code: 'ENV_MISMATCH' })
    expect(result.message).toContain('did not match')
  })

  it('accepts a regular expression expectation', async () => {
    const server = await plainServer(200, 'status: healthy (3 nodes)')
    const entry = entryFor(`${server.url}/health`, {
      health: { url: `${server.url}/health`, expect: '/healthy \\(\\d+ nodes\\)/' },
    })

    const result = await checkHealth(entry)

    expect(result.ok).toBe(true)
  })

  it('treats an unreachable endpoint as PROXY_UNAVAILABLE', async () => {
    // Port 1 on loopback refuses connections.
    const entry = entryFor('http://127.0.0.1:1/health')

    const result = await checkHealth(entry)

    expect(result).toMatchObject({ ok: false, code: 'PROXY_UNAVAILABLE' })
  })

  it('names the proxy in the failure when one is configured', async () => {
    const entry: EnvEntry = {
      tier: 'test',
      url: 'http://127.0.0.1:1/health',
      proxy: 'http://127.0.0.1:2',
    }

    const result = await checkHealth(entry)

    expect(result.ok).toBe(false)
    expect(result.message).toContain('http://127.0.0.1:2')
  })
})

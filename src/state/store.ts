import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeJsonAtomic } from '../core/fs'
import { AttestError } from '../core/result'
import type { EnvName, EnvState, OriginState, StoredCookie } from '../types'

const SAME_SITE_VALUES: ReadonlySet<string> = new Set(['Strict', 'Lax', 'None'])

export function statePath(
  workspaceDir: string,
  project: string,
  env: EnvName,
  account = 'default',
): string {
  return join(workspaceDir, 'projects', project, 'state', env, `${account}.json`)
}

export async function writeState(path: string, state: EnvState): Promise<void> {
  await writeJsonAtomic(path, state, 0o600)
}

export async function readState(path: string): Promise<EnvState> {
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new AttestError(
        'LOGIN_REQUIRED',
        `no saved login state at ${path}; run \`attest login\` first`,
      )
    }
    throw new AttestError(
      'INVALID_CONFIG',
      `cannot read state file ${path}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new AttestError(
      'INVALID_CONFIG',
      `invalid JSON in state file ${path}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }

  return validateState(parsed, path)
}

export function isStateExpired(state: EnvState, now = Date.now()): boolean {
  if (state.cookies.length === 0) {
    return true
  }

  const limit = now / 1000 + 60
  const expiring = state.cookies.filter(
    (cookie): cookie is StoredCookie & { expires: number } =>
      typeof cookie.expires === 'number' && Number.isFinite(cookie.expires) && cookie.expires > 0,
  )

  if (expiring.length === 0) {
    return false
  }

  return expiring.every((cookie) => cookie.expires <= limit)
}

export function fingerprint(input: {
  baseUrl: string
  proxy: string | null
  marker?: string
}): string {
  const material = `${input.baseUrl}|${input.proxy ?? ''}|${input.marker ?? ''}`
  return createHash('sha256').update(material, 'utf8').digest('hex')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === 'string')
}

function isStoredCookie(value: unknown): value is StoredCookie {
  if (!isRecord(value)) {
    return false
  }
  if (typeof value.name !== 'string' || typeof value.value !== 'string') {
    return false
  }
  if (typeof value.domain !== 'string' || typeof value.path !== 'string') {
    return false
  }
  if (
    value.expires !== undefined &&
    (typeof value.expires !== 'number' || !Number.isFinite(value.expires))
  ) {
    return false
  }
  if (value.httpOnly !== undefined && typeof value.httpOnly !== 'boolean') {
    return false
  }
  if (value.secure !== undefined && typeof value.secure !== 'boolean') {
    return false
  }
  if (value.sameSite !== undefined) {
    if (typeof value.sameSite !== 'string' || !SAME_SITE_VALUES.has(value.sameSite)) {
      return false
    }
  }
  return true
}

function isOriginState(value: unknown): value is OriginState {
  if (!isRecord(value)) {
    return false
  }
  if (typeof value.origin !== 'string' || value.origin.length === 0) {
    return false
  }
  if (!isStringRecord(value.localStorage)) {
    return false
  }
  if (value.sessionStorage !== undefined && !isStringRecord(value.sessionStorage)) {
    return false
  }
  return true
}

function invalidState(path: string, reason: string): AttestError {
  return new AttestError('INVALID_CONFIG', `invalid state file ${path}: ${reason}`)
}

function validateState(value: unknown, path: string): EnvState {
  if (!isRecord(value)) {
    throw invalidState(path, 'expected a JSON object')
  }
  if (value.version !== 1) {
    throw invalidState(path, 'version must be 1')
  }
  if (typeof value.project !== 'string' || value.project.length === 0) {
    throw invalidState(path, 'project must be a non-empty string')
  }
  if (typeof value.env !== 'string' || value.env.length === 0) {
    throw invalidState(path, 'env must be a non-empty environment name')
  }
  if (!Array.isArray(value.cookies) || !value.cookies.every(isStoredCookie)) {
    throw invalidState(path, 'cookies must be an array of stored cookies')
  }
  if (!Array.isArray(value.origins) || !value.origins.every(isOriginState)) {
    throw invalidState(path, 'origins must be an array of origin states')
  }
  if (typeof value.account !== 'string' || value.account.length === 0) {
    throw invalidState(path, 'account must be a non-empty string')
  }
  if (typeof value.baseUrl !== 'string' || value.baseUrl.length === 0) {
    throw invalidState(path, 'baseUrl must be a non-empty string')
  }
  if (value.proxy !== null && typeof value.proxy !== 'string') {
    throw invalidState(path, 'proxy must be a string or null')
  }
  if (typeof value.fingerprint !== 'string' || value.fingerprint.length === 0) {
    throw invalidState(path, 'fingerprint must be a non-empty string')
  }
  if (typeof value.capturedAt !== 'string' || value.capturedAt.length === 0) {
    throw invalidState(path, 'capturedAt must be a non-empty string')
  }
  return value as unknown as EnvState
}

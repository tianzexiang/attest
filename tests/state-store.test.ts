import { mkdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AttestError } from '../src/core/result'
import {
  fingerprint,
  isStateExpired,
  readState,
  statePath,
  writeState,
} from '../src/state/store'
import type { EnvState, StoredCookie } from '../src/types'
import { withTempDir } from './helpers/temp'

const BASE_URL = 'https://www.kdocs.cn'
const PROXY = 'http://127.0.0.1:8899'

function makeCookie(overrides: Partial<StoredCookie> = {}): StoredCookie {
  return {
    name: 'sid',
    value: 'secret',
    domain: '.kdocs.cn',
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    ...overrides,
  }
}

async function writeRawState(path: string, contents: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, contents, 'utf8')
}

function makeState(overrides: Partial<EnvState> = {}): EnvState {
  return {
    version: 1,
    project: 'kdocs',
    env: 'test',
    account: 'default',
    baseUrl: BASE_URL,
    proxy: PROXY,
    fingerprint: fingerprint({ baseUrl: BASE_URL, proxy: PROXY }),
    capturedAt: '2026-01-01T00:00:00.000Z',
    cookies: [makeCookie({ expires: 4102444800 })],
    origins: [
      {
        origin: BASE_URL,
        localStorage: { token: 'abc' },
        sessionStorage: { tab: '1' },
      },
    ],
    ...overrides,
  }
}

describe('statePath', () => {
  it('builds projects/<project>/state/<env>/<account>.json', () => {
    expect(statePath('/ws', 'kdocs', 'test')).toBe(
      join('/ws', 'projects', 'kdocs', 'state', 'test', 'default.json'),
    )
    expect(statePath('/ws', 'kdocs', 'prod', 'alice')).toBe(
      join('/ws', 'projects', 'kdocs', 'state', 'prod', 'alice.json'),
    )
  })
})

describe('writeState / readState', () => {
  it('round-trips an EnvState through disk', async () => {
    await withTempDir(async (dir) => {
      const path = statePath(dir, 'kdocs', 'test')
      const state = makeState()

      await writeState(path, state)
      const loaded = await readState(path)

      expect(loaded).toEqual(state)
    })
  })

  it.skipIf(process.platform === 'win32')('writes the state file with mode 0600', async () => {
    await withTempDir(async (dir) => {
      const path = statePath(dir, 'kdocs', 'test')

      await writeState(path, makeState())

      const info = await stat(path)
      expect(info.mode & 0o777).toBe(0o600)
    })
  })

  it('raises LOGIN_REQUIRED when the state file is missing', async () => {
    await withTempDir(async (dir) => {
      const path = statePath(dir, 'kdocs', 'test', 'nobody')

      const error = await readState(path).catch((caught: unknown) => caught)

      expect(error).toBeInstanceOf(AttestError)
      expect((error as AttestError).code).toBe('LOGIN_REQUIRED')
    })
  })

  it('raises INVALID_CONFIG for malformed JSON', async () => {
    await withTempDir(async (dir) => {
      const path = statePath(dir, 'kdocs', 'test')
      await writeRawState(path, '{"version": 1,')

      const error = await readState(path).catch((caught: unknown) => caught)

      expect(error).toBeInstanceOf(AttestError)
      expect((error as AttestError).code).toBe('INVALID_CONFIG')
    })
  })

  it('raises INVALID_CONFIG when version is not 1', async () => {
    await withTempDir(async (dir) => {
      const path = statePath(dir, 'kdocs', 'test')
      await writeRawState(path, JSON.stringify({ ...makeState(), version: 2 }))

      const error = await readState(path).catch((caught: unknown) => caught)

      expect(error).toBeInstanceOf(AttestError)
      expect((error as AttestError).code).toBe('INVALID_CONFIG')
    })
  })

  it('raises INVALID_CONFIG when cookies are not an array', async () => {
    await withTempDir(async (dir) => {
      const path = statePath(dir, 'kdocs', 'test')
      await writeRawState(path, JSON.stringify({ ...makeState(), cookies: 'nope' }))

      const error = await readState(path).catch((caught: unknown) => caught)

      expect(error).toBeInstanceOf(AttestError)
      expect((error as AttestError).code).toBe('INVALID_CONFIG')
    })
  })
})

describe('fingerprint', () => {
  it('is a stable SHA-256 hex digest for identical input', () => {
    const input = { baseUrl: BASE_URL, proxy: PROXY, marker: 'account-a' }

    expect(fingerprint(input)).toBe(fingerprint({ ...input }))
    expect(fingerprint(input)).toMatch(/^[a-f0-9]{64}$/)
  })

  it('changes when baseUrl, proxy, or marker changes', () => {
    const base = { baseUrl: BASE_URL, proxy: PROXY, marker: 'account-a' }

    expect(fingerprint({ ...base, baseUrl: 'https://other.example' })).not.toBe(fingerprint(base))
    expect(fingerprint({ ...base, proxy: 'http://127.0.0.1:9999' })).not.toBe(fingerprint(base))
    expect(fingerprint({ ...base, marker: 'account-b' })).not.toBe(fingerprint(base))
  })
})

describe('isStateExpired', () => {
  const now = Date.UTC(2026, 0, 1)
  const nowSeconds = now / 1000

  it('treats a state with no cookies as expired', () => {
    expect(isStateExpired(makeState({ cookies: [] }), now)).toBe(true)
  })

  it('treats an expired cookie as expired', () => {
    expect(isStateExpired(makeState({ cookies: [makeCookie({ expires: nowSeconds - 1 })] }), now)).toBe(
      true,
    )
  })

  it('treats a cookie expiring within the 60s skew window as expired', () => {
    expect(isStateExpired(makeState({ cookies: [makeCookie({ expires: nowSeconds + 30 })] }), now)).toBe(
      true,
    )
  })

  it('treats a cookie expiring well in the future as valid', () => {
    expect(
      isStateExpired(makeState({ cookies: [makeCookie({ expires: nowSeconds + 3600 })] }), now),
    ).toBe(false)
  })

  it('does not expire a state made only of session cookies', () => {
    expect(isStateExpired(makeState({ cookies: [makeCookie()] }), now)).toBe(false)
  })

  it('ignores session cookies when other cookies are still valid', () => {
    expect(
      isStateExpired(
        makeState({
          cookies: [
            makeCookie(),
            makeCookie({ name: 'other', expires: nowSeconds + 3600 }),
          ],
        }),
        now,
      ),
    ).toBe(false)
  })
})

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, type Browser } from 'playwright'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserContext } from 'playwright'
import type { EnvState, ProjectConfig } from '../src/types'

// Agent B owns src/state/capture and src/state/store. Mock both so this suite
// exercises loginToEnv's orchestration without depending on their progress.
vi.mock('../src/state/capture', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/state/capture')>()
  return {
    ...actual,
    captureState: async (
      context: BrowserContext,
      meta: import('../src/state/capture').CaptureMeta,
    ): Promise<EnvState> => {
      const cookies = (await context.cookies()).map((cookie) => ({
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path,
        expires: cookie.expires,
        httpOnly: cookie.httpOnly,
        secure: cookie.secure,
        sameSite: cookie.sameSite,
      }))
      const origins: EnvState['origins'] = []
      for (const raw of meta.origins) {
        const origin = new URL(raw).origin
        const page = await context.newPage()
        await page.goto(origin)
        const localStorage = await page.evaluate(() =>
          Object.fromEntries(Object.entries(window.localStorage)),
        )
        await page.close()
        origins.push({ origin, localStorage })
      }
      return {
        version: 1,
        project: meta.project,
        env: meta.env,
        account: meta.account,
        baseUrl: meta.baseUrl,
        proxy: meta.proxy,
        fingerprint: meta.fingerprint,
        capturedAt: new Date().toISOString(),
        cookies,
        origins,
      }
    },
  }
})

vi.mock('../src/state/store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/state/store')>()
  const { mkdir, writeFile } = await import('node:fs/promises')
  const { dirname } = await import('node:path')
  return {
    ...actual,
    fingerprint: ({ baseUrl, proxy }: { baseUrl: string; proxy: string | null }) =>
      `test-fingerprint:${baseUrl}:${proxy ?? 'direct'}`,
    writeState: async (path: string, state: EnvState) => {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
    },
  }
})

import { loginToEnv } from '../src/browser/login'
import { AttestError } from '../src/core/result'
import { defaultProject, makeTempDir, removeDir, sendHtml, startServer } from './helpers'

type TestServer = Awaited<ReturnType<typeof startServer>>

const LOGIN_HTML = `<!doctype html>
<html>
  <body>
    <h1>Sign in</h1>
    <script>
      document.cookie = 'wps_sid=sid-from-login; path=/';
      localStorage.setItem('token', 'token-from-login');
    </script>
  </body>
</html>`

const HOME_HTML = `<!doctype html><html><body><h1>Home</h1></body></html>`

let server: TestServer
let tempDir: string
let restoreBrowser: Browser | undefined

beforeEach(async () => {
  server = await startServer((req, res) => {
    if (req.url?.startsWith('/login')) {
      sendHtml(res, LOGIN_HTML)
      return
    }
    sendHtml(res, HOME_HTML)
  })
  tempDir = await makeTempDir()
})

afterEach(async () => {
  await restoreBrowser?.close()
  restoreBrowser = undefined
  await server.close()
  await removeDir(tempDir)
})

function projectConfig(): ProjectConfig {
  const base = defaultProject()
  return {
    ...base,
    envs: {
      local: { tier: 'dev', url: server.url },
      test: { tier: 'test', url: server.url },
      prod: { tier: 'prod', url: server.url },
    },
    loginUrl: `${server.url}/login`,
  }
}

/** The login entry for the local environment of `projectConfig()`. */
function localEntry(project: ProjectConfig) {
  return project.envs.local
}

describe('loginToEnv integration', () => {
  it('captures cookies and localStorage to the state file and restores them', async () => {
    const statePath = join(tempDir, 'projects', 'kdocs', 'state', 'local', 'default.json')
    let waited = false

    const state = await loginToEnv({
      project: projectConfig(),
      env: 'local',
      entry: localEntry(projectConfig()),
      account: 'default',
      statePath,
      headed: false,
      waitForLogin: async () => {
        waited = true
      },
    })

    expect(waited).toBe(true)
    expect(existsSync(statePath)).toBe(true)

    const persisted = JSON.parse(await readFile(statePath, 'utf8')) as EnvState
    expect(persisted.cookies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'wps_sid', value: 'sid-from-login' }),
      ]),
    )
    expect(persisted.origins).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          origin: server.url,
          localStorage: expect.objectContaining({ token: 'token-from-login' }),
        }),
      ]),
    )
    expect(state.cookies).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'wps_sid' })]),
    )

    // Restore the persisted state into a brand-new browser context.
    restoreBrowser = await chromium.launch()
    const context = await restoreBrowser.newContext()
    await context.addCookies(persisted.cookies)
    const originState = persisted.origins.find((entry) => entry.origin === server.url)
    expect(originState).toBeDefined()
    if (!originState) throw new Error('missing origin state')
    await context.addInitScript((saved: typeof originState) => {
      if (window.location.origin !== saved.origin) return
      for (const [key, value] of Object.entries(saved.localStorage)) {
        window.localStorage.setItem(key, value)
      }
    }, originState)
    const page = await context.newPage()
    await page.goto(`${server.url}/home`)

    expect(await page.evaluate(() => window.localStorage.getItem('token'))).toBe(
      'token-from-login',
    )
    expect(await page.evaluate(() => document.cookie)).toContain('wps_sid=sid-from-login')
    await context.close()
  }, 120_000)

  it('writes login progress to stderr so --json stdout stays machine-readable', async () => {
    const statePath = join(tempDir, 'stdout-clean.json')
    const stdout: string[] = []
    const spy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(((chunk: unknown) => {
        stdout.push(String(chunk))
        return true
      }) as never)
    try {
      await loginToEnv({
        project: projectConfig(),
        env: 'local',
        entry: localEntry(projectConfig()),
        account: 'default',
        statePath,
        headed: false,
        waitForLogin: async () => {},
      })
    } finally {
      spy.mockRestore()
    }

    expect(stdout.join('')).not.toContain('[attest]')
    expect(existsSync(statePath)).toBe(true)
  }, 120_000)

  it('falls back to waiting for the wps_sid cookie when stdin is not a TTY', async () => {
    const statePath = join(tempDir, 'state.json')
    const stdin = process.stdin as NodeJS.ReadStream
    const original = Object.getOwnPropertyDescriptor(stdin, 'isTTY')
    Object.defineProperty(stdin, 'isTTY', { value: false, configurable: true })
    try {
      const state = await loginToEnv({
        project: projectConfig(),
        env: 'local',
        entry: localEntry(projectConfig()),
        account: 'default',
        statePath,
        headed: false,
      })

      expect(state.cookies).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: 'wps_sid' })]),
      )
      expect(existsSync(statePath)).toBe(true)
    } finally {
      if (original) {
        Object.defineProperty(stdin, 'isTTY', original)
      } else {
        Reflect.deleteProperty(stdin, 'isTTY')
      }
    }
  }, 120_000)

  it('propagates LOGIN_REQUIRED and writes no state when login is abandoned', async () => {
    const statePath = join(tempDir, 'abandoned.json')

    await expect(
      loginToEnv({
        project: projectConfig(),
        env: 'local',
        entry: localEntry(projectConfig()),
        account: 'default',
        statePath,
        headed: false,
        waitForLogin: async () => {
          throw new AttestError('LOGIN_REQUIRED', 'user cancelled login')
        },
      }),
    ).rejects.toMatchObject({ code: 'LOGIN_REQUIRED' })

    expect(existsSync(statePath)).toBe(false)
  }, 120_000)
})

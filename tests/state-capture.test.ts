import { chromium, type Browser, type BrowserContext } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  applyStateToContext,
  applyStateToTesterArmyBrowser,
  captureState,
  type CaptureMeta,
  type TesterArmyBrowserLike,
} from '../src/state/capture'
import { fingerprint } from '../src/state/store'
import type { EnvState, OriginState } from '../src/types'
import { sendHtml, startServer, type TestServer } from './helpers/server'

const SEED_HTML = `<!doctype html>
<html>
  <body>
    <script>
      document.cookie = 'attest_session=seed; path=/';
      localStorage.setItem('attest-ls', 'local-value');
      sessionStorage.setItem('attest-ss', 'session-value');
    </script>
  </body>
</html>`

const CHECK_HTML = '<!doctype html><html><body>check</body></html>'

let browser: Browser
let server: TestServer

function meta(origins: string[] = [server.url]): CaptureMeta {
  return {
    project: 'kdocs',
    env: 'test',
    account: 'default',
    baseUrl: server.url,
    proxy: null,
    fingerprint: fingerprint({ baseUrl: server.url, proxy: null }),
    origins,
  }
}

async function captureSeedState(): Promise<EnvState> {
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    await page.goto(`${server.url}/seed`)
    return await captureState(context, meta([server.url, `${server.url}/seed`]))
  } finally {
    await context.close()
  }
}

beforeAll(async () => {
  server = await startServer((req, res) => {
    const path = req.url?.split('?')[0] ?? '/'
    if (path === '/' || path === '/seed') {
      sendHtml(res, SEED_HTML)
      return
    }
    if (path === '/check') {
      sendHtml(res, CHECK_HTML)
      return
    }
    sendHtml(res, 'not found', 404)
  })
  browser = await chromium.launch()
})

afterAll(async () => {
  await browser?.close()
  await server?.close()
})

describe('captureState', () => {
  it('captures cookies and storage for each unique origin', async () => {
    const context = await browser.newContext()
    try {
      const page = await context.newPage()
      await page.goto(`${server.url}/seed`)

      const state = await captureState(context, meta([server.url, `${server.url}/seed`]))

      expect(state.version).toBe(1)
      expect(state.project).toBe('kdocs')
      expect(state.env).toBe('test')
      expect(state.account).toBe('default')
      expect(state.baseUrl).toBe(server.url)
      expect(state.proxy).toBeNull()
      expect(state.fingerprint).toBe(fingerprint({ baseUrl: server.url, proxy: null }))
      expect(Number.isNaN(Date.parse(state.capturedAt))).toBe(false)

      expect(state.origins).toHaveLength(1)
      const originState = state.origins[0] as OriginState
      expect(originState.origin).toBe(new URL(server.url).origin)
      expect(originState.localStorage).toMatchObject({ 'attest-ls': 'local-value' })
      expect(originState.sessionStorage).toMatchObject({ 'attest-ss': 'session-value' })

      const cookie = state.cookies.find((item) => item.name === 'attest_session')
      expect(cookie).toMatchObject({
        value: 'seed',
        domain: '127.0.0.1',
        path: '/',
        httpOnly: false,
        secure: false,
        sameSite: 'Lax',
      })
      expect(cookie?.expires).toBeUndefined()
    } finally {
      await context.close()
    }
  })

  it('defaults missing sameSite to Lax, drops session expiry, and dedupes origins', async () => {
    const navigated: string[] = []
    const fakeContext = {
      cookies: async () => [
        {
          name: 'sid',
          value: 'value',
          domain: 'example.test',
          path: '/',
          expires: -1,
          httpOnly: true,
          secure: true,
        },
      ],
      newPage: async () => ({
        goto: async (url: string) => {
          navigated.push(url)
        },
        evaluate: async () => ({ localStorage: {}, sessionStorage: {} }),
        close: async () => undefined,
      }),
    }

    const state = await captureState(fakeContext as unknown as BrowserContext, {
      project: 'kdocs',
      env: 'test',
      account: 'default',
      baseUrl: 'https://example.test',
      proxy: null,
      fingerprint: fingerprint({ baseUrl: 'https://example.test', proxy: null }),
      origins: ['https://example.test/path-a', 'https://example.test/path-b'],
    })

    expect(state.cookies).toEqual([
      {
        name: 'sid',
        value: 'value',
        domain: 'example.test',
        path: '/',
        httpOnly: true,
        secure: true,
        sameSite: 'Lax',
      },
    ])
    expect(navigated).toEqual(['https://example.test'])
    expect(state.origins).toEqual([
      { origin: 'https://example.test', localStorage: {}, sessionStorage: {} },
    ])
  })
})

describe('applyStateToContext', () => {
  it('restores cookies and origin storage into a fresh context', async () => {
    const state = await captureSeedState()

    const restored = await browser.newContext()
    try {
      await applyStateToContext(restored, state)
      const page = await restored.newPage()
      await page.goto(`${server.url}/check`)

      const seen = await page.evaluate(() => ({
        cookie: document.cookie,
        localStorage: localStorage.getItem('attest-ls'),
        sessionStorage: sessionStorage.getItem('attest-ss'),
      }))

      expect(seen.cookie).toContain('attest_session=seed')
      expect(seen.localStorage).toBe('local-value')
      expect(seen.sessionStorage).toBe('session-value')
    } finally {
      await restored.close()
    }
  })

  it('does not write storage into a different origin', async () => {
    const state = await captureSeedState()
    const other = await startServer((_req, res) => sendHtml(res, CHECK_HTML))
    const restored = await browser.newContext()
    try {
      await applyStateToContext(restored, state)
      const page = await restored.newPage()
      await page.goto(other.url)

      const seen = await page.evaluate(() => ({
        localStorage: localStorage.getItem('attest-ls'),
        sessionStorage: sessionStorage.getItem('attest-ss'),
      }))

      expect(seen).toEqual({ localStorage: null, sessionStorage: null })
    } finally {
      await restored.close()
      await other.close()
    }
  })
})

describe('applyStateToTesterArmyBrowser', () => {
  it('forwards cookies and an origin-aware init script to the browser adapter', async () => {
    const state = await captureSeedState()
    const calls: { cookies?: unknown[]; script?: unknown; arg?: unknown } = {}
    const browserLike: TesterArmyBrowserLike = {
      async setCookies(cookies) {
        calls.cookies = cookies
      },
      async addInitScript(script, arg) {
        calls.script = script
        calls.arg = arg
      },
    }

    await applyStateToTesterArmyBrowser(browserLike, state)

    expect(calls.cookies).toEqual(state.cookies)
    expect(calls.arg).toEqual(state.origins)
    expect(typeof calls.script).toBe('function')

    const context = await browser.newContext()
    try {
      await context.addInitScript(
        calls.script as (origins: OriginState[]) => void,
        calls.arg as OriginState[],
      )
      const page = await context.newPage()
      await page.goto(`${server.url}/check`)

      expect(await page.evaluate(() => localStorage.getItem('attest-ls'))).toBe('local-value')
      expect(await page.evaluate(() => sessionStorage.getItem('attest-ss'))).toBe('session-value')
    } finally {
      await context.close()
    }
  })
})

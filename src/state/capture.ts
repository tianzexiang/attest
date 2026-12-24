import type { Browser, BrowserContext } from 'playwright'
import { AttestError } from '../core/result'
import type { EnvName, EnvState, OriginState, StoredCookie } from '../types'

export interface CaptureMeta {
  project: string
  env: EnvName
  account: string
  baseUrl: string
  proxy: string | null
  fingerprint: string
  origins: string[]
}

type PlaywrightCookie = Awaited<ReturnType<BrowserContext['cookies']>>[number]

interface StorageSnapshot {
  localStorage: Record<string, string>
  sessionStorage: Record<string, string>
}

export async function captureState(
  context: BrowserContext,
  meta: CaptureMeta,
): Promise<EnvState> {
  const contextCookies = await context.cookies()
  const cookies = contextCookies.map(toStoredCookie)
  const origins = await captureOrigins(context, meta.origins)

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
}

export async function applyStateToContext(
  context: BrowserContext,
  state: EnvState,
): Promise<void> {
  await context.addCookies(state.cookies)
  await context.addInitScript(restoreStorageForOrigin, state.origins)
}

/**
 * Borrows a snapshot from a browser that is already running: reads the cookies
 * and per-origin storage of its default context and shapes them into the same
 * `EnvState` attest writes itself. The browser keeps running; the caller only
 * detaches. This is how a browser that a human already logged into (for
 * example agent-browser) hands its session over without a second login.
 */
export async function captureStateFromBrowser(
  browser: Browser,
  meta: CaptureMeta,
): Promise<EnvState> {
  const context = browser.contexts()[0]
  if (context === undefined) {
    throw new AttestError(
      'LOGIN_REQUIRED',
      'the attached browser has no open context; open a page in it, log in, then retry',
    )
  }

  const cookies = (await context.cookies()).map(toStoredCookie)
  if (cookies.length === 0) {
    throw new AttestError(
      'LOGIN_REQUIRED',
      'the attached browser holds no cookies; log in there first, then retry',
    )
  }

  const origins = await captureOrigins(context, meta.origins)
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
}

export interface TesterArmyBrowserLike {
  setCookies(cookies: unknown[]): Promise<void>
  addInitScript(script: unknown, arg?: unknown): Promise<void>
  clearCookies?(): Promise<void>
}

export async function applyStateToTesterArmyBrowser(
  browser: TesterArmyBrowserLike,
  state: EnvState,
): Promise<void> {
  await browser.setCookies(state.cookies)
  await browser.addInitScript(restoreStorageForOrigin, state.origins)
}

function toStoredCookie(cookie: PlaywrightCookie): StoredCookie {
  const stored: StoredCookie = {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: cookie.path,
  }

  if (
    typeof cookie.expires === 'number' &&
    Number.isFinite(cookie.expires) &&
    cookie.expires > 0
  ) {
    stored.expires = cookie.expires
  }
  if (typeof cookie.httpOnly === 'boolean') {
    stored.httpOnly = cookie.httpOnly
  }
  if (typeof cookie.secure === 'boolean') {
    stored.secure = cookie.secure
  }
  stored.sameSite = cookie.sameSite ?? 'Lax'

  return stored
}

async function captureOrigins(
  context: BrowserContext,
  sources: string[],
): Promise<OriginState[]> {
  const seen = new Set<string>()
  const states: OriginState[] = []

  for (const source of sources) {
    const origin = normalizeOrigin(source)
    if (seen.has(origin)) {
      continue
    }
    seen.add(origin)
    states.push(await captureOrigin(context, origin))
  }

  return states
}

function normalizeOrigin(source: string): string {
  try {
    return new URL(source).origin
  } catch {
    throw new AttestError('INVALID_CONFIG', `invalid origin for state capture: ${source}`)
  }
}

async function captureOrigin(
  context: BrowserContext,
  origin: string,
): Promise<OriginState> {
  const page = await context.newPage()
  try {
    await page.goto(origin, { waitUntil: 'domcontentloaded' })
    const snapshot: StorageSnapshot = await page.evaluate(() => {
      const read = (storage: Storage): Record<string, string> => {
        const entries: Record<string, string> = {}
        for (let index = 0; index < storage.length; index += 1) {
          const key = storage.key(index)
          if (key === null) {
            continue
          }
          const value = storage.getItem(key)
          if (value !== null) {
            entries[key] = value
          }
        }
        return entries
      }
      return {
        localStorage: read(window.localStorage),
        sessionStorage: read(window.sessionStorage),
      }
    })

    return {
      origin,
      localStorage: snapshot.localStorage,
      sessionStorage: snapshot.sessionStorage,
    }
  } finally {
    await page.close()
  }
}

/**
 * Runs inside the page (serialized by Playwright via addInitScript). It must stay
 * self-contained: no imports, no closure over module state.
 */
function restoreStorageForOrigin(origins: OriginState[]): void {
  try {
    const current = window.location.origin
    const match = Array.isArray(origins)
      ? origins.find((entry) => entry?.origin === current)
      : undefined
    if (!match) {
      return
    }

    for (const [key, value] of Object.entries(match.localStorage ?? {})) {
      window.localStorage.setItem(key, value)
    }
    for (const [key, value] of Object.entries(match.sessionStorage ?? {})) {
      window.sessionStorage.setItem(key, value)
    }
  } catch {
    // Storage can be unavailable (opaque origins, sandboxed frames); restoring is best effort.
  }
}

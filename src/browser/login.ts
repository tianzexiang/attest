import { createInterface } from 'node:readline'
import { chromium, type Browser, type BrowserContext } from 'playwright'
import { AttestError } from '../core/result'
import { captureState, captureStateFromBrowser, type CaptureMeta } from '../state/capture'
import { fingerprint, writeState } from '../state/store'
import type { EnvEntry, EnvState, ProjectConfig } from '../types'
import { launchChromium } from './launch'

const LOGIN_COOKIE = 'wps_sid'
const LOGIN_WAIT_TIMEOUT_MS = 5 * 60 * 1000
const COOKIE_POLL_INTERVAL_MS = 500
const CDP_ATTACH_TIMEOUT_MS = 15_000

export interface LoginOptions {
  project: ProjectConfig
  env: string
  entry: EnvEntry
  account: string
  statePath: string
  headed?: boolean
  /**
   * Borrow the session from a browser that is already running: read its
   * cookies and storage instead of opening a window and waiting for a login.
   */
  cdpEndpoint?: string
  /** Test/runtime hook that replaces the interactive wait. */
  waitForLogin?: () => Promise<void>
}

export async function loginToEnv(options: LoginOptions): Promise<EnvState> {
  const { project, env, entry, account, statePath } = options
  const proxy = entry.proxy ?? null
  const baseUrl = entry.url

  if (options.cdpEndpoint !== undefined && options.cdpEndpoint.trim() !== '') {
    return borrowFromBrowser(options, options.cdpEndpoint.trim(), proxy, baseUrl)
  }

  process.stderr.write(
    `[attest] Log in to ${project.project}/${env} as "${account}" at ${project.loginUrl}\n`,
  )
  process.stderr.write(
    '[attest] Complete the login flow in the browser window the tool just opened.\n',
  )

  const browser = await launchChromium({ proxy, headed: options.headed })
  try {
    const context = await browser.newContext()
    const page = await context.newPage()
    await page.goto(project.loginUrl)
    await waitForLoginCompletion(options, context)

    // Include where the login flow really ended (SSO often redirects) so a
    // token kept in that origin's storage is captured too.
    const origins = collectOrigins([baseUrl, project.loginUrl, page.url()])
    const meta: CaptureMeta = {
      project: project.project,
      env,
      account,
      baseUrl,
      proxy,
      fingerprint: fingerprint({ baseUrl, proxy }),
      origins,
    }
    const state = await captureState(context, meta)
    await writeState(statePath, state)
    process.stderr.write(`[attest] Login state saved to ${statePath}\n`)
    return state
  } finally {
    await browser.close().catch(() => undefined)
  }
}

/**
 * Reads the session out of a running browser over CDP. Nothing is launched and
 * nothing is closed: the browser keeps its own profile, attest just takes a
 * copy. Cookies the environment forces (grayscale switches) are merged in, so
 * the snapshot matches what a test run would send.
 */
async function borrowFromBrowser(
  options: LoginOptions,
  endpoint: string,
  proxy: string | null,
  baseUrl: string,
): Promise<EnvState> {
  process.stderr.write(`[attest] Reading the login state from ${endpoint}\n`)

  let browser: Browser
  try {
    browser = await chromium.connectOverCDP(endpoint, { timeout: CDP_ATTACH_TIMEOUT_MS })
  } catch (error) {
    throw new AttestError(
      'LOGIN_REQUIRED',
      `cannot attach to the browser at ${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }

  try {
    const origins = collectOrigins([baseUrl, options.project.loginUrl])
    const meta: CaptureMeta = {
      project: options.project.project,
      env: options.env,
      account: options.account,
      baseUrl,
      proxy,
      fingerprint: fingerprint({ baseUrl, proxy }),
      origins,
    }
    const state = await captureStateFromBrowser(browser, meta)
    await writeState(options.statePath, state)
    process.stderr.write(`[attest] Login state saved to ${options.statePath}\n`)
    return state
  } finally {
    // Detach only; the browser belongs to whoever started it.
    await browser.close().catch(() => undefined)
  }
}

async function waitForLoginCompletion(
  options: LoginOptions,
  context: BrowserContext,
): Promise<void> {
  if (options.waitForLogin) {
    await options.waitForLogin()
    return
  }

  if (process.stdin.isTTY) {
    await waitForEnter()
    return
  }

  process.stderr.write(
    `[attest] No interactive terminal detected; waiting up to 5 minutes for the "${LOGIN_COOKIE}" cookie...\n`,
  )
  await waitForCookie(context, LOGIN_COOKIE, LOGIN_WAIT_TIMEOUT_MS)
}

function waitForEnter(): Promise<void> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr })
    rl.question('[attest] Press Enter once you are logged in... ', () => {
      rl.close()
      resolve()
    })
  })
}

async function waitForCookie(
  context: BrowserContext,
  name: string,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const cookies = await context.cookies()
    if (cookies.some((cookie) => cookie.name === name)) {
      return
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      throw new AttestError(
        'LOGIN_REQUIRED',
        `login not detected: timed out after ${Math.round(timeoutMs / 60_000)} minutes waiting for cookie "${name}"`,
      )
    }
    await sleep(Math.min(COOKIE_POLL_INTERVAL_MS, remaining))
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function collectOrigins(urls: string[]): string[] {
  const origins: string[] = []
  for (const raw of urls) {
    let origin: string
    try {
      origin = new URL(raw).origin
    } catch {
      throw new AttestError('INVALID_CONFIG', `invalid URL in project config: ${raw}`)
    }
    if (origin === 'null') {
      throw new AttestError('INVALID_CONFIG', `URL has no origin: ${raw}`)
    }
    if (!origins.includes(origin)) {
      origins.push(origin)
    }
  }
  return origins
}

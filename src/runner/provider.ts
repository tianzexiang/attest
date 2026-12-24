import { createServer } from 'node:net'
import type { BrowserLease, BrowserProvider, BrowserReleaseContext } from '@e2e-dev/web'
import { chromium } from 'playwright'

const DEFAULT_PROXY_PORT = '8899'
const DEFAULT_CDP_TIMEOUT_MS = 15_000
const CDP_POLL_INTERVAL_MS = 100

export interface LaunchChromiumOptions {
  headless: boolean
  proxy?: {
    server: string
    bypass: string
  }
  args: string[]
}

/** The piece of Playwright's `Browser` this provider needs. */
export interface LaunchedBrowser {
  close(): Promise<void> | void
}

export type LaunchChromiumFn = (options: LaunchChromiumOptions) => Promise<LaunchedBrowser>

export interface ProxyProviderOptions {
  /**
   * Full proxy URL for this environment. `null` or an empty string launches
   * Chromium directly; leaving it undefined falls back to `proxyPort`, which
   * keeps a project's own `e2e run` working outside `attest run`.
   */
  proxyUrl?: string | null
  proxyPort?: string
  headed?: boolean
  /** Test seams; default to a free local port, Playwright, and the CDP probe. */
  allocatePort?: () => Promise<number>
  launchChromium?: LaunchChromiumFn
  resolveCdpEndpoint?: (port: number) => Promise<string>
}

interface BrowserRecord {
  browser: LaunchedBrowser
  runId: string
  targetName: string
}

function proxyServer(options: ProxyProviderOptions): string | null {
  if (options.proxyUrl !== undefined) {
    const url = options.proxyUrl?.trim() ?? ''
    return url === '' ? null : url
  }
  return `http://127.0.0.1:${options.proxyPort || DEFAULT_PROXY_PORT}`
}

/** Reserves a loopback port, then releases it for Chromium to bind. */
function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close((error) => {
        if (error) {
          reject(error)
        } else if (port > 0) {
          resolve(port)
        } else {
          reject(new Error('failed to allocate a local debugging port'))
        }
      })
    })
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Polls Chromium's `/json/version` until it names a CDP WebSocket. */
export async function waitForCdpEndpoint(
  port: number,
  timeoutMs = DEFAULT_CDP_TIMEOUT_MS,
): Promise<string> {
  const url = `http://127.0.0.1:${port}/json/version`
  const deadline = Date.now() + timeoutMs
  let lastError: unknown

  for (;;) {
    try {
      const response = await fetch(url)
      if (response.ok) {
        const info = (await response.json()) as { webSocketDebuggerUrl?: unknown }
        if (typeof info.webSocketDebuggerUrl === 'string' && info.webSocketDebuggerUrl !== '') {
          return info.webSocketDebuggerUrl
        }
        lastError = new Error('response has no webSocketDebuggerUrl')
      } else {
        lastError = new Error(`HTTP ${response.status}`)
      }
    } catch (error) {
      lastError = error
    }

    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      break
    }
    await sleep(Math.min(CDP_POLL_INTERVAL_MS, remaining))
  }

  const detail =
    lastError instanceof Error && lastError.message !== '' ? `: ${lastError.message}` : ''
  throw new Error(
    `Chromium did not expose a CDP endpoint on ${url} within ${timeoutMs}ms${detail}`,
  )
}

export interface AttachProviderOptions {
  /** A DevTools endpoint of a browser that is already running. */
  endpoint: string
}

/**
 * Leases a browser that already exists: attest never starts or stops it, it
 * only attaches for the run and detaches afterwards. That is what makes a
 * long-lived, already-logged-in browser (agent-browser and friends) usable as
 * the target, without attest taking ownership of its lifetime.
 */
export function createAttachProvider(options: AttachProviderOptions): BrowserProvider {
  const endpoint = options.endpoint.trim()
  if (endpoint === '') {
    throw new Error('createAttachProvider needs a CDP endpoint (ws://, wss://, or http://)')
  }
  let sequence = 0

  return {
    name: 'attest-attach',
    scope: 'worker',

    async acquire(request): Promise<BrowserLease> {
      sequence += 1
      const id = `${request.runId}:${request.slot}:${sequence}`
      request.log?.(`attest attach browser ${id} at ${endpoint}`)
      // Detaching is the engine's job; there is nothing for this provider to
      // close, because the browser belongs to whoever started it.
      return { id, cdpEndpoint: endpoint }
    },

    async release(): Promise<void> {
      // Intentionally empty: attach leaves the remote browser running.
    },

    async sweep(): Promise<readonly string[]> {
      return []
    },
  }
}

export function createProxyProvider(options: ProxyProviderOptions = {}): BrowserProvider {
  const proxy = proxyServer(options)
  const headed = options.headed === true
  const allocatePort = options.allocatePort ?? allocateFreePort
  const launchChromium: LaunchChromiumFn =
    options.launchChromium ?? ((launchOptions) => chromium.launch(launchOptions))
  const resolveCdpEndpoint =
    options.resolveCdpEndpoint ?? ((port: number) => waitForCdpEndpoint(port))
  const browsers = new Map<string, BrowserRecord>()
  let sequence = 0

  return {
    name: 'attest-proxy',
    scope: 'worker',

    async acquire(request): Promise<BrowserLease> {
      const port = await allocatePort()
      const browser = await launchChromium({
        headless: !headed,
        ...(proxy
          ? {
              proxy: {
                server: proxy,
                bypass: '<-loopback>',
              },
            }
          : {}),
        args: [`--remote-debugging-port=${port}`],
      })

      let cdpEndpoint: string
      try {
        cdpEndpoint = await resolveCdpEndpoint(port)
      } catch (error) {
        await Promise.resolve(browser.close()).catch(() => undefined)
        throw error
      }

      sequence += 1
      const id = `${request.runId}:${request.slot}:${sequence}`
      browsers.set(id, { browser, runId: request.runId, targetName: request.targetName })

      const lease: BrowserLease = { id, cdpEndpoint }
      request.log?.(`attest proxy browser ${id} ready at ${lease.cdpEndpoint}`)
      return lease
    },

    async release(lease): Promise<void> {
      const record = browsers.get(lease.id)
      if (!record) return
      browsers.delete(lease.id)
      await record.browser.close()
    },

    async sweep(context: BrowserReleaseContext): Promise<readonly string[]> {
      const released: string[] = []
      for (const [id, record] of browsers) {
        if (record.runId !== context.runId || record.targetName !== context.targetName) {
          continue
        }
        browsers.delete(id)
        await Promise.resolve(record.browser.close()).catch(() => undefined)
        released.push(id)
      }
      return released
    },
  }
}

import type { BrowserReleaseContext, BrowserRequest } from '@e2e-dev/web'
import { describe, expect, it, vi } from 'vitest'
import {
  createAttachProvider,
  createProxyProvider,
  type LaunchChromiumFn,
  type ProxyProviderOptions,
} from '../src/runner/provider'

function makeRequest(overrides: Partial<BrowserRequest> = {}): BrowserRequest {
  return {
    runId: 'run-1',
    targetName: 'attest',
    slot: 0,
    slots: 1,
    env: {},
    signal: new AbortController().signal,
    log: () => {},
    ...overrides,
  }
}

function makeReleaseContext(): BrowserReleaseContext {
  return {
    runId: 'run-1',
    targetName: 'attest',
    env: {},
    signal: new AbortController().signal,
    log: () => {},
  }
}

function makeOptions(overrides: Partial<ProxyProviderOptions> = {}): {
  options: ProxyProviderOptions
  launchChromium: ReturnType<typeof vi.fn<LaunchChromiumFn>>
  close: ReturnType<typeof vi.fn>
} {
  const close = vi.fn(async () => {})
  const launchChromium = vi.fn<LaunchChromiumFn>(async () => ({ close }))
  return {
    options: {
      allocatePort: async () => 9333,
      launchChromium,
      resolveCdpEndpoint: async (port) => `ws://127.0.0.1:${port}/devtools/browser/fake`,
      ...overrides,
    },
    launchChromium,
    close,
  }
}

describe('createProxyProvider', () => {
  it('launches chromium behind the proxy and returns its CDP endpoint', async () => {
    const { options, launchChromium } = makeOptions({ proxyPort: '9123' })

    const provider = createProxyProvider(options)

    expect(provider.name).toBe('attest-proxy')
    expect(provider.scope).toBe('worker')

    const lease = await provider.acquire(makeRequest())

    expect(launchChromium).toHaveBeenCalledTimes(1)
    expect(launchChromium).toHaveBeenCalledWith({
      headless: true,
      proxy: {
        server: 'http://127.0.0.1:9123',
        bypass: '<-loopback>',
      },
      args: ['--remote-debugging-port=9333'],
    })
    expect(lease.id).toBeTruthy()
    expect(lease.cdpEndpoint).toBe('ws://127.0.0.1:9333/devtools/browser/fake')
  })

  it('opens a headed browser when headed is set and defaults the proxy port', async () => {
    const { options, launchChromium } = makeOptions({ headed: true })

    const provider = createProxyProvider(options)
    await provider.acquire(makeRequest())

    expect(launchChromium).toHaveBeenCalledWith({
      headless: false,
      proxy: {
        server: 'http://127.0.0.1:8899',
        bypass: '<-loopback>',
      },
      args: ['--remote-debugging-port=9333'],
    })
  })

  it('uses a full proxy URL when proxyUrl is given', async () => {
    const { options, launchChromium } = makeOptions({ proxyUrl: 'http://10.0.0.5:8899' })

    const provider = createProxyProvider(options)
    await provider.acquire(makeRequest())

    expect(launchChromium).toHaveBeenCalledWith({
      headless: true,
      proxy: {
        server: 'http://10.0.0.5:8899',
        bypass: '<-loopback>',
      },
      args: ['--remote-debugging-port=9333'],
    })
  })

  it('launches directly when proxyUrl is null or empty', async () => {
    for (const proxyUrl of [null, '']) {
      const { options, launchChromium } = makeOptions({ proxyUrl })

      const provider = createProxyProvider(options)
      await provider.acquire(makeRequest())

      expect(launchChromium).toHaveBeenCalledWith({
        headless: true,
        args: ['--remote-debugging-port=9333'],
      })
    }
  })

  it('closes the browser once on release', async () => {
    const { options, close } = makeOptions()

    const provider = createProxyProvider(options)
    const lease = await provider.acquire(makeRequest())

    await provider.release(lease, makeReleaseContext())
    expect(close).toHaveBeenCalledTimes(1)

    await provider.release(lease, makeReleaseContext())
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('keeps one browser per lease id', async () => {
    let port = 9333
    const closes = [vi.fn(async () => {}), vi.fn(async () => {})]
    const launchChromium = vi.fn<LaunchChromiumFn>(async () => {
      const close = closes.shift()
      if (!close) throw new Error('no browser left')
      return { close }
    })
    const { options } = makeOptions({
      allocatePort: async () => {
        port += 1
        return port
      },
      launchChromium,
    })

    const provider = createProxyProvider(options)
    const first = await provider.acquire(makeRequest({ slot: 0 }))
    const second = await provider.acquire(makeRequest({ slot: 1 }))

    expect(first.id).not.toBe(second.id)
    expect(first.cdpEndpoint).toBe('ws://127.0.0.1:9334/devtools/browser/fake')
    expect(second.cdpEndpoint).toBe('ws://127.0.0.1:9335/devtools/browser/fake')

    await provider.release(first, makeReleaseContext())
    await provider.release(second, makeReleaseContext())
  })

  it('closes the browser when the CDP endpoint never appears', async () => {
    const { options, close } = makeOptions({
      resolveCdpEndpoint: async () => {
        throw new Error('no endpoint')
      },
    })

    const provider = createProxyProvider(options)

    await expect(provider.acquire(makeRequest())).rejects.toThrow('no endpoint')
    expect(close).toHaveBeenCalledTimes(1)
  })
})

describe('createAttachProvider', () => {
  it('hands back the given endpoint without launching a browser', async () => {
    const provider = createAttachProvider({ endpoint: 'http://127.0.0.1:9500' })

    const lease = await provider.acquire(makeRequest())

    expect(lease.cdpEndpoint).toBe('http://127.0.0.1:9500')
    expect(provider.name).toBe('attest-attach')
    expect(provider.scope).toBe('worker')
  })

  it('gives every lease its own id but the same endpoint', async () => {
    const provider = createAttachProvider({ endpoint: 'ws://127.0.0.1:9500/devtools/browser/x' })

    const first = await provider.acquire(makeRequest({ slot: 0 }))
    const second = await provider.acquire(makeRequest({ slot: 1 }))

    expect(first.id).not.toBe(second.id)
    expect(first.cdpEndpoint).toBe(second.cdpEndpoint)
  })

  it('leaves the remote browser running on release and sweep', async () => {
    const provider = createAttachProvider({ endpoint: 'http://127.0.0.1:9500' })
    const lease = await provider.acquire(makeRequest())

    // Nothing to assert beyond "does not throw": an attach provider owns no
    // browser process, so both hooks are deliberately empty.
    await expect(provider.release?.(lease, makeReleaseContext())).resolves.toBeUndefined()
    await expect(provider.sweep?.(makeReleaseContext())).resolves.toEqual([])
  })

  it('rejects an empty endpoint', () => {
    expect(() => createAttachProvider({ endpoint: '   ' })).toThrow(/CDP endpoint/)
  })
})

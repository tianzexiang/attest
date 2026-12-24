import { describe, expect, it } from 'vitest'
import { resolveBrowser, resolveContext } from '../src/env/resolve'
import type { ProjectConfig } from '../src/types'

function project(overrides: Partial<ProjectConfig> = {}): ProjectConfig {
  return {
    tool: 'attest',
    project: 'kdocs',
    codeDir: '../code',
    envs: { test: { tier: 'test', url: 'https://365.kdocs.cn' } },
    loginUrl: 'https://account.wps.cn',
    testDir: 'tests',
    caseDir: 'cases',
    ...overrides,
  }
}

const agentBrowser = {
  abl: {
    mode: 'attach' as const,
    endpoint: 'http://127.0.0.1:9501',
    setup: {
      summary: '本地开发用的常驻浏览器，代理 49899',
      steps: ['node <agent-browser>/scripts/browser-manager.mjs ensure abl'],
      verify: 'curl -sS http://127.0.0.1:9501/json/version',
    },
  },
  abd: {
    mode: 'attach' as const,
    endpoint: 'http://127.0.0.1:9500',
    setup: {
      summary: '部署后环境用的常驻浏览器，代理 8899',
      steps: ['node <agent-browser>/scripts/browser-manager.mjs ensure abd'],
      verify: 'curl -sS http://127.0.0.1:9500/json/version',
    },
  },
  abp: {
    mode: 'attach' as const,
    endpoint: 'http://127.0.0.1:9502',
  },
}

describe('resolveBrowser', () => {
  const entry = { tier: 'test' as const, url: 'https://365.kdocs.cn' }

  it('launches a fresh Chromium when nothing names a browser', () => {
    expect(resolveBrowser(project(), entry)).toEqual({ mode: 'launch' })
  })

  it('uses the browser an environment names', () => {
    const withBrowser = project({
      envs: { test: { ...entry, browser: 'abd' } },
      browsers: agentBrowser,
    })

    const plan = resolveBrowser(withBrowser, withBrowser.envs.test)

    expect(plan.mode).toBe('attach')
    expect(plan.name).toBe('abd')
    expect(plan.endpoint).toBe('http://127.0.0.1:9500')
    expect(plan.setup?.summary).toContain('部署后环境')
  })

  it('lets an explicit --browser win over the environment default', () => {
    const withBrowser = project({
      envs: { test: { ...entry, browser: 'abd' } },
      browsers: agentBrowser,
    })

    const plan = resolveBrowser(withBrowser, withBrowser.envs.test, 'abl')

    expect(plan.name).toBe('abl')
    expect(plan.endpoint).toBe('http://127.0.0.1:9501')
  })

  it('lets an explicit --cdp endpoint win over everything', () => {
    const withBrowser = project({
      envs: { test: { ...entry, browser: 'abd' } },
      browsers: agentBrowser,
    })

    const plan = resolveBrowser(withBrowser, withBrowser.envs.test, 'abl', 'http://127.0.0.1:7000')

    expect(plan).toEqual({ mode: 'attach', endpoint: 'http://127.0.0.1:7000' })
  })

  it('carries the setup notes so a caller can print how to start it', () => {
    const withBrowser = project({ browsers: agentBrowser })
    const plan = resolveBrowser(withBrowser, entry, 'abd')

    expect(plan.setup?.steps).toEqual([
      'node <agent-browser>/scripts/browser-manager.mjs ensure abd',
    ])
    expect(plan.setup?.verify).toContain('9500')
  })

  it('names what is defined when the browser is unknown', () => {
    const withBrowser = project({ browsers: agentBrowser })
    expect(() => resolveBrowser(withBrowser, entry, 'abz')).toThrow(/unknown browser "abz".*abl, abd, abp/)
  })

  it('explains how to fix a bare attach name', () => {
    expect(() => resolveBrowser(project(), entry, 'attach')).toThrow(/needs an endpoint/)
  })

  it('rejects an attach entry without an endpoint through resolveContext', () => {
    const withBrowser = project({
      envs: { test: { ...entry, browser: 'broken' } },
      browsers: { broken: { mode: 'attach' } },
    })

    expect(() => resolveContext({ project: withBrowser, env: 'test' })).toThrow(/has no endpoint/)
  })
})

describe('resolveContext browser plan', () => {
  it('defaults to launching when the project defines no browsers', () => {
    expect(resolveContext({ project: project(), env: 'test' }).browser).toEqual({
      mode: 'launch',
    })
  })

  it('resolves the named browser into the context', () => {
    const withBrowser = project({
      envs: { test: { tier: 'test', url: 'https://365.kdocs.cn', browser: 'abp' } },
      browsers: agentBrowser,
    })

    const context = resolveContext({ project: withBrowser, env: 'test' })

    expect(context.browser.mode).toBe('attach')
    expect(context.browser.endpoint).toBe('http://127.0.0.1:9502')
  })
})

describe('probeCdpEndpoint', () => {
  it('reports a dead endpoint as unreachable', async () => {
    const { probeCdpEndpoint } = await import('../src/runner/run')
    const result = await probeCdpEndpoint('http://127.0.0.1:1')

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toContain('/json/version')
  })

  it('rejects a non-URL endpoint', async () => {
    const { probeCdpEndpoint } = await import('../src/runner/run')
    const result = await probeCdpEndpoint('not a url')

    expect(result).toMatchObject({ ok: false })
  })
})

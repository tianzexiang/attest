import { describe, expect, it } from 'vitest'
import {
  assertProdConfirmed,
  envCookies,
  envFingerprint,
  resolveContext,
} from '../src/env/resolve'
import type { EnvTier, ProjectConfig } from '../src/types'

function project(overrides: Partial<ProjectConfig> = {}): ProjectConfig {
  return {
    tool: 'attest',
    project: 'kdocs',
    codeDir: '../code',
    envs: {
      test: {
        tier: 'test',
        url: 'https://365.kdocs.cn',
        proxy: 'http://127.0.0.1:8899',
      },
      prod: { tier: 'prod', url: 'https://www.kdocs.cn' },
    },
    loginUrl: 'https://account.wps.cn',
    testDir: 'tests',
    caseDir: 'cases',
    ...overrides,
  }
}

describe('envCookies', () => {
  it('returns nothing when the environment declares no cookies', () => {
    expect(
      envCookies({ tier: 'test', url: 'https://365.kdocs.cn' }),
    ).toEqual([])
  })

  it('scopes declared cookies to the exact host of the environment URL', () => {
    const cookies = envCookies({
      tier: 'test',
      url: 'https://365.kdocs.cn',
      cookies: { app_engine_env: 'test_perf', db_agent_env: 'test_perf' },
    })

    expect(cookies).toEqual([
      { name: 'app_engine_env', value: 'test_perf', domain: '365.kdocs.cn', path: '/' },
      { name: 'db_agent_env', value: 'test_perf', domain: '365.kdocs.cn', path: '/' },
    ])
  })

  it('widens the cookie domain when the environment asks for it', () => {
    const cookies = envCookies({
      tier: 'test',
      url: 'https://365.kdocs.cn',
      cookies: { app_engine_env: 'test_perf' },
      cookieDomain: '.kdocs.cn',
    })

    expect(cookies).toEqual([
      { name: 'app_engine_env', value: 'test_perf', domain: '.kdocs.cn', path: '/' },
    ])
  })

  it('keeps a two-label host as the cookie domain', () => {
    const cookies = envCookies({
      tier: 'test',
      url: 'https://example.test',
      cookies: { flag: 'on' },
    })

    expect(cookies).toEqual([{ name: 'flag', value: 'on', domain: 'example.test', path: '/' }])
  })

  it('throws on an unparsable environment URL', () => {
    expect(() =>
      envCookies({ tier: 'test', url: 'not a url', cookies: { flag: 'on' } }),
    ).toThrow(/not a valid URL/)
  })
})

describe('resolveContext', () => {
  it('resolves the named environment', () => {
    const context = resolveContext({ project: project(), env: 'test' })

    expect(context).toMatchObject({
      project: 'kdocs',
      env: 'test',
      tier: 'test',
      baseUrl: 'https://365.kdocs.cn',
      proxy: 'http://127.0.0.1:8899',
      accounts: ['default'],
    })
  })

  it('uses defaultEnv when --env is omitted', () => {
    const context = resolveContext({
      project: project({ defaultEnv: 'prod' }),
    })

    expect(context.env).toBe('prod')
    expect(context.tier).toBe('prod')
  })

  it('uses the only environment when there is exactly one and no defaultEnv', () => {
    const context = resolveContext({
      project: project({ envs: { only: { tier: 'dev', url: 'http://127.0.0.1:3000' } } }),
    })

    expect(context.env).toBe('only')
    expect(context.proxy).toBeNull()
  })

  it('refuses to guess between several environments', () => {
    expect(() => resolveContext({ project: project() })).toThrow(/defines several environments/)
  })

  it('lists the defined environments when the name is unknown', () => {
    expect(() => resolveContext({ project: project(), env: 'staging' })).toThrow(
      /unknown environment "staging".*test, prod/,
    )
  })

  it('carries the environment cookies into the context', () => {
    const context = resolveContext({
      project: project({
        envs: {
          test_perf: {
            tier: 'test',
            url: 'https://365.kdocs.cn',
            cookies: { app_engine_env: 'test_perf' },
          },
        },
      }),
      env: 'test_perf',
    })

    expect(context.extraCookies).toEqual([
      { name: 'app_engine_env', value: 'test_perf', domain: '365.kdocs.cn', path: '/' },
    ])
  })

  it('accepts several accounts', () => {
    const context = resolveContext({ project: project(), env: 'test', accounts: ['a', 'b'] })
    expect(context.accounts).toEqual(['a', 'b'])
  })

  it('rejects a duplicated account', () => {
    expect(() =>
      resolveContext({ project: project(), env: 'test', accounts: ['a', 'a'] }),
    ).toThrow(/listed twice/)
  })

  it('rejects an account the project does not declare when it declares any', () => {
    expect(() =>
      resolveContext({
        project: project({ accounts: { first: { note: 'owner' } } }),
        env: 'test',
        accounts: ['second'],
      }),
    ).toThrow(/unknown account "second".*first/)
  })

  it('accepts a declared account', () => {
    const context = resolveContext({
      project: project({ accounts: { first: { note: 'owner' } } }),
      env: 'test',
      accounts: ['first'],
    })
    expect(context.accounts).toEqual(['first'])
  })

  it('fingerprints the destination so a snapshot cannot cross environments', () => {
    const a = resolveContext({ project: project(), env: 'test' })
    const b = resolveContext({ project: project(), env: 'prod' })

    expect(a.fingerprint).not.toBe(b.fingerprint)
    expect(a.fingerprint).toBe(
      envFingerprint({ baseUrl: 'https://365.kdocs.cn', proxy: 'http://127.0.0.1:8899' }),
    )
  })

  it('gives two environments with the same URL and proxy the same fingerprint', () => {
    const shared = { tier: 'test' as EnvTier, url: 'https://365.kdocs.cn' }
    const context = resolveContext({
      project: project({ envs: { one: shared, two: { ...shared } } }),
      env: 'two',
    })

    expect(context.fingerprint).toBe(
      envFingerprint({ baseUrl: 'https://365.kdocs.cn', proxy: null }),
    )
  })
})

describe('assertProdConfirmed', () => {
  const testContext = resolveContext({ project: project(), env: 'test' })
  const prodContext = resolveContext({ project: project(), env: 'prod' })

  it('lets a test-tier environment through without a confirmation', () => {
    expect(() => assertProdConfirmed(testContext, false)).not.toThrow()
  })

  it('names the refused subcommand, so login gets a login command', () => {
    try {
      assertProdConfirmed(prodContext, false, 'login')
    } catch (error) {
      const action = (error as { action?: { command?: string } }).action
      expect(action?.command).toMatch(/^attest login /)
      expect(action?.command).toContain('--confirm-prod')
    }
  })

  it('lets a confirmed production environment through', () => {
    expect(() => assertProdConfirmed(prodContext, true)).not.toThrow()
  })

  it('refuses an unconfirmed production environment and names the flag', () => {
    expect(() => assertProdConfirmed(prodContext, false)).toThrow(/--confirm-prod/)
    try {
      assertProdConfirmed(prodContext, false)
    } catch (error) {
      expect(error).toMatchObject({ code: 'PROD_CONFIRMATION_REQUIRED' })
      // The action must be a command the caller can paste as-is.
      const action = (error as { action?: { command?: string } }).action
      expect(action?.command).toContain('--confirm-prod')
      expect(action?.command).toContain('attest run')
    }
  })
})

import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  envNames,
  loadProject,
  projectConfigPath,
  resolveEnvEntry,
  saveProject,
  validateProject,
} from '../src/config'
import type { ProjectConfig } from '../src/types'
import { withTempDir } from './helpers/temp'
import { createWorkspace } from '../src/workspace'

function validConfig(project = 'kdocs'): ProjectConfig {
  return {
    tool: 'attest',
    project,
    codeDir: '../code',
    envs: {
      local: {
        tier: 'dev',
        url: 'http://127.0.0.1:3000',
        proxy: 'http://127.0.0.1:8899',
        setup: {
          summary: 'local build behind whistle',
          steps: ['pnpm dev:wo', 'select the routing rule in whistle'],
          verify: 'curl -x http://127.0.0.1:8899 -sS -o /dev/null -w "%{http_code}\\n" https://365.kdocs.cn',
        },
      },
      test: {
        tier: 'test',
        url: 'https://www.kdocs.cn/l/test',
        proxy: 'http://127.0.0.1:8899',
        health: { url: 'https://www.kdocs.cn/health', expect: 'ok', expectStatus: 200 },
      },
      test_perf: {
        tier: 'test',
        url: 'https://www.kdocs.cn/l/test',
        proxy: 'http://127.0.0.1:8899',
        cookies: { app_engine_env: 'test_perf' },
      },
      prod: { tier: 'prod', url: 'https://www.kdocs.cn/l/prod' },
    },
    defaultEnv: 'test',
    loginUrl: 'https://account.wps.cn',
    testDir: 'tests',
    caseDir: 'cases',
  }
}

function expectInvalid(raw: unknown, project?: string): Error {
  try {
    validateProject(raw, project)
  } catch (error) {
    expect(error).toMatchObject({ code: 'INVALID_CONFIG' })
    const message = (error as Error).message
    expect(message).toMatch(/project\.json|invalid project config/i)
    return error as Error
  }
  throw new Error('expected validateProject to throw')
}

describe('project config', () => {
  it('validates a complete config', () => {
    const config = validConfig()
    expect(validateProject(config)).toEqual(config)
    expect(validateProject(config, 'kdocs')).toEqual(config)
  })

  it('round-trips environments, setup notes, and extra cookies', async () => {
    await withTempDir(async (root) => {
      const { workspaceDir } = await createWorkspace(root)
      await mkdir(join(workspaceDir, 'projects', 'kdocs'), { recursive: true })

      await saveProject(workspaceDir, 'kdocs', validConfig())
      const loaded = await loadProject(workspaceDir, 'kdocs')

      expect(loaded.defaultEnv).toBe('test')
      expect(envNames(loaded)).toEqual(['local', 'test', 'test_perf', 'prod'])
      expect(loaded.envs.local.setup?.steps).toEqual([
        'pnpm dev:wo',
        'select the routing rule in whistle',
      ])
      expect(loaded.envs.test_perf.cookies).toEqual({ app_engine_env: 'test_perf' })
      expect(projectConfigPath(workspaceDir, 'kdocs')).toBe(
        join(workspaceDir, 'projects', 'kdocs', 'project.json'),
      )
    })
  })

  it('accepts environment names that are entirely the project own', () => {
    const config: ProjectConfig = {
      ...validConfig(),
      envs: {
        ci: { tier: 'test', url: 'https://example.test' },
      },
      defaultEnv: 'ci',
    }

    expect(validateProject(config).envs.ci.tier).toBe('test')
  })

  it('accepts dashes and underscores in environment names', () => {
    const config: ProjectConfig = {
      ...validConfig(),
      envs: {
        'test-perf_2': { tier: 'test', url: 'https://www.kdocs.cn' },
      },
      defaultEnv: undefined,
    }

    expect(envNames(validateProject(config))).toEqual(['test-perf_2'])
  })

  it('rejects an environment without a tier', () => {
    const config = validConfig()
    delete (config.envs.test as { tier?: string }).tier
    expectInvalid(config)
  })

  it('rejects an unknown tier and names the allowed ones', () => {
    const config = validConfig()
    ;(config.envs.test as unknown as Record<string, unknown>).tier = 'staging'
    const error = expectInvalid(config)
    expect(error.message).toContain('dev, test, prod')
  })

  it('rejects an environment without a url', () => {
    const config = validConfig()
    delete (config.envs.test as { url?: string }).url
    expectInvalid(config)
  })

  it('rejects a config that defines no environment at all', () => {
    const config = { ...validConfig(), envs: {} }
    const error = expectInvalid(config)
    expect(error.message).toMatch(/at least one environment/)
  })

  it('rejects a defaultEnv that names no defined environment', () => {
    const config = { ...validConfig(), defaultEnv: 'staging' }
    const error = expectInvalid(config)
    expect(error.message).toContain('staging')
  })

  it('accepts a config without defaultEnv', () => {
    const config = { ...validConfig(), defaultEnv: undefined }
    expect(validateProject(config).defaultEnv).toBeUndefined()
  })

  it('round-trips the optional model block', async () => {
    await withTempDir(async (root) => {
      const { workspaceDir } = await createWorkspace(root)
      await mkdir(join(workspaceDir, 'projects', 'kdocs'), { recursive: true })
      const config = {
        ...validConfig(),
        model: { name: 'deepseek-v4.1-flash', baseURL: 'https://gateway.wps.cn/v1', apiKeyEnv: 'WPS_GATEWAY_KEY' },
      }

      await saveProject(workspaceDir, 'kdocs', config)
      const loaded = await loadProject(workspaceDir, 'kdocs')

      expect(loaded.model).toEqual(config.model)
    })
  })

  it('rejects a model block with a bad base url or empty name', () => {
    expectInvalid({ ...validConfig(), model: { name: '', baseURL: 'https://gw.example.com/v1' } })
    expectInvalid({ ...validConfig(), model: { name: 'm', baseURL: 'not-a-url' } })
  })

  it('rejects a wrong tool marker', () => {
    expectInvalid({ ...validConfig(), tool: 'other' })
  })

  it('rejects a config whose project name does not match its directory', () => {
    expectInvalid(validConfig('other'), 'kdocs')
  })

  it('names the failing field paths in the error', () => {
    const config = validConfig() as unknown as Record<string, unknown>
    delete config.loginUrl
    const error = expectInvalid(config)
    expect(error.message).toContain('loginUrl')
  })

  it('reports account notes when declared', () => {
    const config: ProjectConfig = {
      ...validConfig(),
      accounts: { alice: { note: 'document owner' }, bob: { note: 'link viewer' } },
    }

    expect(validateProject(config).accounts?.alice.note).toBe('document owner')
  })

  it('loadProject throws a helpful error when the file is missing', async () => {
    await withTempDir(async (root) => {
      const { workspaceDir } = await createWorkspace(root)
      await expect(loadProject(workspaceDir, 'missing')).rejects.toMatchObject({
        code: 'INVALID_CONFIG',
      })
    })
  })
})

describe('resolveEnvEntry', () => {
  const config = validConfig()

  it('resolves the named environment', () => {
    const { name, entry } = resolveEnvEntry(config, 'test_perf')
    expect(name).toBe('test_perf')
    expect(entry.tier).toBe('test')
    expect(entry.cookies).toEqual({ app_engine_env: 'test_perf' })
  })

  it('falls back to defaultEnv', () => {
    expect(resolveEnvEntry(config).name).toBe('test')
  })

  it('falls back to the only environment when there is no defaultEnv', () => {
    const single: ProjectConfig = {
      ...config,
      defaultEnv: undefined,
      envs: { ci: config.envs.test },
    }
    expect(resolveEnvEntry(single).name).toBe('ci')
  })

  it('refuses to pick among several environments without a name', () => {
    const many: ProjectConfig = { ...config, defaultEnv: undefined }
    expect(() => resolveEnvEntry(many)).toThrow(/defines several environments/)
  })

  it('lists what is defined when the name is unknown', () => {
    expect(() => resolveEnvEntry(config, 'staging')).toThrow(/unknown environment "staging"/)
  })
})

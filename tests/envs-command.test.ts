import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runEnvs, type EnvReport } from '../src/commands/envs'
import type { ProjectConfig } from '../src/types'
import { withTempDir } from './helpers/temp'
import { makeWorkspace } from './helpers/workspace'

async function workspaceWith(root: string, project: ProjectConfig): Promise<string> {
  const { workspaceDir, projectDir: dir } = await makeWorkspace(root, [project.project])
  await writeFile(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`)
  return workspaceDir
}

function teamProject(): ProjectConfig {
  return {
    tool: 'attest',
    project: 'kdocs',
    codeDir: '../code',
    envs: {
      local: {
        tier: 'dev',
        url: 'https://365.kdocs.cn',
        proxy: 'http://127.0.0.1:8899',
        setup: {
          summary: '本地构建 + 测试环境后端，由 pnpm dev:wo 生成 whistle 规则',
          steps: ['在 db-atomic 跑 pnpm dev:wo', '确认 whistle 选中规则'],
          verify: "curl -x http://127.0.0.1:8899 -sS -o /dev/null -w '%{http_code}\\n' https://365.kdocs.cn/latest",
        },
      },
      test: {
        tier: 'test',
        url: 'https://365.kdocs.cn',
        proxy: 'http://127.0.0.1:8899',
        setup: { summary: '共享测试环境' },
      },
      prod: { tier: 'prod', url: 'https://www.kdocs.cn' },
    },
    defaultEnv: 'test',
    loginUrl: 'https://account.wps.cn',
    testDir: 'tests',
    caseDir: 'cases',
  }
}

describe('attest envs', () => {
  it('lists every environment with its tier, destination, and setup notes', async () => {
    await withTempDir(async (root) => {
      const workspace = await workspaceWith(root, teamProject())

      const result = await runEnvs({ workspace, project: 'kdocs' })

      expect(result.ok).toBe(true)
      const data = result.data as { defaultEnv: string; envs: EnvReport[] }
      expect(data.defaultEnv).toBe('test')
      expect(data.envs.map((env) => [env.name, env.tier])).toEqual([
        ['local', 'dev'],
        ['test', 'test'],
        ['prod', 'prod'],
      ])
    })
  })

  it('reports the setup steps and the verify command', async () => {
    await withTempDir(async (root) => {
      const workspace = await workspaceWith(root, teamProject())

      const result = await runEnvs({ workspace, project: 'kdocs', env: 'local' })

      const env = (result.data as { envs: EnvReport[] }).envs[0]
      expect(env.setup.summary).toContain('pnpm dev:wo')
      expect(env.setup.steps).toEqual(['在 db-atomic 跑 pnpm dev:wo', '确认 whistle 选中规则'])
      expect(env.setup.verify).toContain('curl -x http://127.0.0.1:8899')
    })
  })

  it('marks the default environment and an environment without setup notes', async () => {
    await withTempDir(async (root) => {
      const workspace = await workspaceWith(root, teamProject())

      const result = await runEnvs({ workspace, project: 'kdocs' })

      const envs = (result.data as { envs: EnvReport[] }).envs
      expect(envs.find((env) => env.name === 'test')?.isDefault).toBe(true)
      expect(envs.find((env) => env.name === 'local')?.isDefault).toBe(false)
      expect(envs.find((env) => env.name === 'prod')?.setup.summary).toBeNull()
      expect(envs.find((env) => env.name === 'prod')?.setup.steps).toEqual([])
    })
  })

  it('says whether a login snapshot already exists', async () => {
    await withTempDir(async (root) => {
      const workspace = await workspaceWith(root, teamProject())
      const stateDir = join(workspace, 'projects', 'kdocs', 'state', 'test')
      await mkdir(stateDir, { recursive: true })
      await writeFile(join(stateDir, 'default.json'), '{}')

      const result = await runEnvs({ workspace, project: 'kdocs' })

      const envs = (result.data as { envs: EnvReport[] }).envs
      expect(envs.find((env) => env.name === 'test')?.stateCaptured).toBe(true)
      expect(envs.find((env) => env.name === 'local')?.stateCaptured).toBe(false)
    })
  })

  it('lists the cookie names an environment injects', async () => {
    await withTempDir(async (root) => {
      const project = teamProject()
      project.envs.test_perf = {
        tier: 'test',
        url: 'https://365.kdocs.cn',
        cookies: { app_engine_env: 'test_perf' },
      }
      const workspace = await workspaceWith(root, project)

      const result = await runEnvs({ workspace, project: 'kdocs', env: 'test_perf' })

      expect((result.data as { envs: EnvReport[] }).envs[0].cookies).toEqual(['app_engine_env'])
    })
  })

  it('rejects an unknown environment and lists what exists', async () => {
    await withTempDir(async (root) => {
      const workspace = await workspaceWith(root, teamProject())

      const result = await runEnvs({ workspace, project: 'kdocs', env: 'staging' })

      expect(result.ok).toBe(false)
      expect(result.code).toBe('INVALID_CONFIG')
      expect(result.message).toContain('staging')
      expect(result.message).toContain('local, test, prod')
    })
  })
})

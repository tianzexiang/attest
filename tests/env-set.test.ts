import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runEnvSet } from '../src/commands/env-set'
import { runEnvs, type EnvReport } from '../src/commands/envs'
import { loadProject } from '../src/config'
import type { ProjectConfig } from '../src/types'
import { withTempDir } from './helpers/temp'
import { makeWorkspace } from './helpers/workspace'

async function setupProject(root: string, project: ProjectConfig = baseProject()): Promise<string> {
  const { workspaceDir, projectDir } = await makeWorkspace(root, [project.project])
  await writeFile(join(projectDir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`)
  return workspaceDir
}

function baseProject(): ProjectConfig {
  return {
    tool: 'attest',
    project: 'kdocs',
    codeDir: '../code',
    envs: { test: { tier: 'test', url: 'https://365.kdocs.cn' } },
    defaultEnv: 'test',
    loginUrl: 'https://account.wps.cn',
    testDir: 'tests',
    caseDir: 'cases',
  }
}

async function writeEntry(root: string, entry: unknown, name = 'entry.json'): Promise<string> {
  const path = join(root, name)
  await writeFile(path, `${JSON.stringify(entry)}\n`)
  return path
}

describe('attest env set', () => {
  it('adds an environment an agent explored', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, {
        tier: 'dev',
        url: 'https://365.kdocs.cn',
        proxy: 'http://127.0.0.1:8899',
        setup: {
          summary: '本地构建 + 测试环境后端',
          steps: ['在 db-atomic 跑 pnpm dev:wo', '确认 whistle 规则已选中'],
          verify: "curl -x http://127.0.0.1:8899 -sS -o /dev/null -w '%{http_code}\\n' https://365.kdocs.cn/latest",
        },
      })

      const result = await runEnvSet({ workspace, project: 'kdocs', env: 'local', from })

      expect(result.ok, result.message).toBe(true)
      const saved = await loadProject(workspace, 'kdocs')
      expect(saved.envs.local.tier).toBe('dev')
      expect(saved.envs.local.setup?.steps).toEqual([
        '在 db-atomic 跑 pnpm dev:wo',
        '确认 whistle 规则已选中',
      ])
    })
  })

  it('keeps the other environments intact', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, { tier: 'prod', url: 'https://www.kdocs.cn' })

      await runEnvSet({ workspace, project: 'kdocs', env: 'prod', from })

      const saved = await loadProject(workspace, 'kdocs')
      expect(Object.keys(saved.envs)).toEqual(['test', 'prod'])
      expect(saved.envs.test.tier).toBe('test')
    })
  })

  it('can make the new environment the default', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, { tier: 'dev', url: 'http://127.0.0.1:3000' })

      const result = await runEnvSet({
        workspace,
        project: 'kdocs',
        env: 'local',
        from,
        makeDefault: true,
      })

      expect(result.ok).toBe(true)
      expect((await loadProject(workspace, 'kdocs')).defaultEnv).toBe('local')
    })
  })

  it('refuses to overwrite without --replace', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, { tier: 'test', url: 'https://other.test' })

      const result = await runEnvSet({ workspace, project: 'kdocs', env: 'test', from })

      expect(result.ok).toBe(false)
      expect(result.message).toContain('--replace')
      expect((await loadProject(workspace, 'kdocs')).envs.test.url).toBe('https://365.kdocs.cn')
    })
  })

  it('rewrites an existing environment with --replace', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, { tier: 'test', url: 'https://replaced.test' })

      const result = await runEnvSet({
        workspace,
        project: 'kdocs',
        env: 'test',
        from,
        replace: true,
      })

      expect(result.ok).toBe(true)
      expect((await loadProject(workspace, 'kdocs')).envs.test.url).toBe('https://replaced.test')
    })
  })

  it('rejects a missing tier and leaves the file untouched', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const before = await readFile(join(workspace, 'projects', 'kdocs', 'project.json'), 'utf8')
      const from = await writeEntry(root, { url: 'https://365.kdocs.cn' })

      const result = await runEnvSet({ workspace, project: 'kdocs', env: 'local', from })

      expect(result.ok).toBe(false)
      expect(result.code).toBe('INVALID_CONFIG')
      expect(result.message).toContain('tier')
      expect(await readFile(join(workspace, 'projects', 'kdocs', 'project.json'), 'utf8')).toBe(before)
    })
  })

  it('rejects an unknown field instead of silently dropping it', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, {
        tier: 'dev',
        url: 'https://365.kdocs.cn',
        cookiesDomain: '.kdocs.cn',
      })

      const result = await runEnvSet({ workspace, project: 'kdocs', env: 'local', from })

      expect(result.ok).toBe(false)
      expect(result.message).toContain('cookiesDomain')
      expect(result.message).toContain('cookieDomain')
    })
  })

  it('rejects malformed JSON with a repair hint', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = join(root, 'broken.json')
      await writeFile(from, '{ tier: dev }\n')

      const result = await runEnvSet({ workspace, project: 'kdocs', env: 'local', from })

      expect(result.ok).toBe(false)
      expect(result.message).toContain('not valid JSON')
    })
  })

  it('the saved environment shows up in attest envs', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, {
        tier: 'test',
        url: 'https://365.kdocs.cn',
        cookies: { app_engine_env: 'test_perf' },
        setup: { summary: '灰度', steps: ['选中灰度规则'], verify: 'curl -x http://127.0.0.1:8899 https://365.kdocs.cn' },
      })

      await runEnvSet({ workspace, project: 'kdocs', env: 'test_perf', from })
      const listed = await runEnvs({ workspace, project: 'kdocs', env: 'test_perf' })

      const env = (listed.data as { envs: EnvReport[] }).envs[0]
      expect(env.name).toBe('test_perf')
      expect(env.cookies).toEqual(['app_engine_env'])
      expect(env.setup.summary).toBe('灰度')
    })
  })

  it('refuses an empty environment name', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, { tier: 'test', url: 'https://365.kdocs.cn' })

      const result = await runEnvSet({ workspace, project: 'kdocs', env: '  ', from })

      expect(result.ok).toBe(false)
      expect(result.message).toContain('name is required')
    })
  })
})

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runBrowserSet, runBrowserUnbind } from '../src/commands/browser-set'
import { runEnvs, type EnvReport } from '../src/commands/envs'
import { loadProject } from '../src/config'
import { resolveContext } from '../src/env/resolve'
import type { ProjectConfig } from '../src/types'
import { withTempDir } from './helpers/temp'
import { makeWorkspace } from './helpers/workspace'

async function setupProject(root: string): Promise<string> {
  const project: ProjectConfig = {
    tool: 'attest',
    project: 'kdocs',
    codeDir: '../code',
    envs: { test: { tier: 'test', url: 'https://365.kdocs.cn' } },
    defaultEnv: 'test',
    loginUrl: 'https://account.wps.cn',
    testDir: 'tests',
    caseDir: 'cases',
  }
  const { workspaceDir, projectDir } = await makeWorkspace(root, ['kdocs'])
  await writeFile(join(projectDir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`)
  return workspaceDir
}

async function writeEntry(root: string, entry: unknown): Promise<string> {
  const path = join(root, 'browser.json')
  await writeFile(path, `${JSON.stringify(entry)}\n`)
  return path
}

const abdEntry = {
  mode: 'attach',
  endpoint: 'http://127.0.0.1:9500',
  setup: {
    summary: '部署后环境的常驻浏览器，经 whistle 8899',
    steps: ['node <agent-browser>/scripts/browser-manager.mjs ensure abd'],
    verify: 'curl -sS http://127.0.0.1:9500/json/version',
  },
}

describe('attest browser-set', () => {
  it('records a browser an agent discovered', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, abdEntry)

      const result = await runBrowserSet({
        workspace,
        project: 'kdocs',
        name: 'abd',
        from,
      })

      expect(result.ok, result.message).toBe(true)
      const saved = await loadProject(workspace, 'kdocs')
      expect(saved.browsers?.abd).toMatchObject({
        mode: 'attach',
        endpoint: 'http://127.0.0.1:9500',
      })
      expect(saved.browsers?.abd.setup?.steps).toHaveLength(1)
    })
  })

  it('tells the caller how to use it', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, abdEntry)

      const result = await runBrowserSet({ workspace, project: 'kdocs', name: 'abd', from })

      expect((result.data as { use: string }).use).toContain('--browser abd')
    })
  })

  it('rejects attach without an endpoint', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, { mode: 'attach' })

      const result = await runBrowserSet({ workspace, project: 'kdocs', name: 'abd', from })

      expect(result.ok).toBe(false)
      expect(result.message).toContain('endpoint')
    })
  })

  it('rejects an unknown field', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, { mode: 'attach', cdp: 'http://127.0.0.1:9500' })

      const result = await runBrowserSet({ workspace, project: 'kdocs', name: 'abd', from })

      expect(result.ok).toBe(false)
      expect(result.message).toContain('cdp')
      expect(result.message).toContain('endpoint')
    })
  })

  it('refuses to overwrite without --replace', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, abdEntry)
      await runBrowserSet({ workspace, project: 'kdocs', name: 'abd', from })

      const again = await runBrowserSet({ workspace, project: 'kdocs', name: 'abd', from })

      expect(again.ok).toBe(false)
      expect(again.message).toContain('--replace')
    })
  })

  it('removes a browser on request', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, abdEntry)
      await runBrowserSet({ workspace, project: 'kdocs', name: 'abd', from })

      const removed = await runBrowserSet({
        workspace,
        project: 'kdocs',
        name: 'abd',
        from: '',
        remove: true,
      })

      expect(removed.ok).toBe(true)
      expect((await loadProject(workspace, 'kdocs')).browsers).toBeUndefined()
    })
  })

  it('a recorded browser is usable by resolveContext', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, abdEntry)
      await runBrowserSet({ workspace, project: 'kdocs', name: 'abd', from })

      const project = await loadProject(workspace, 'kdocs')
      const context = resolveContext({ project, env: 'test', browser: 'abd' })

      expect(context.browser.mode).toBe('attach')
      expect(context.browser.endpoint).toBe('http://127.0.0.1:9500')
    })
  })

  it('envs reports the browser an environment names', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, abdEntry)
      await runBrowserSet({ workspace, project: 'kdocs', name: 'abd', from })

      // Point the test environment at the recorded browser.
      const [, dir] = [workspace, join(workspace, 'projects', 'kdocs')]
      const project = JSON.parse(await readFile(join(dir, 'project.json'), 'utf8'))
      project.envs.test.browser = 'abd'
      await writeFile(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`)

      const listed = await runEnvs({ workspace, project: 'kdocs', env: 'test' })
      const env = (listed.data as { envs: EnvReport[] }).envs[0]

      expect(env.browser).toMatchObject({
        name: 'abd',
        mode: 'attach',
        endpoint: 'http://127.0.0.1:9500',
      })
      expect(env.browser.setup.verify).toContain('9500')
    })
  })
})

describe('binding a browser to environments', () => {
  it('binds to one environment so later runs need no --browser', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, abdEntry)

      const result = await runBrowserSet({
        workspace,
        project: 'kdocs',
        name: 'abd',
        from,
        envs: 'test',
      })

      expect(result.ok, result.message).toBe(true)
      const saved = await loadProject(workspace, 'kdocs')
      expect(saved.envs.test.browser).toBe('abd')
      expect((result.data as { use: string }).use).toBe(
        'attest run --project kdocs --env test',
      )
    })
  })

  it('binds to every environment with "all"', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, abdEntry)
      const projectPath = join(workspace, 'projects', 'kdocs', 'project.json')
      const project = JSON.parse(await readFile(projectPath, 'utf8'))
      project.envs.local = { tier: 'dev', url: 'https://365.kdocs.cn' }
      await writeFile(projectPath, `${JSON.stringify(project, null, 2)}\n`)

      const result = await runBrowserSet({
        workspace,
        project: 'kdocs',
        name: 'abd',
        from,
        envs: 'all',
      })

      expect(result.ok).toBe(true)
      const saved = await loadProject(workspace, 'kdocs')
      expect(saved.envs.test.browser).toBe('abd')
      expect(saved.envs.local.browser).toBe('abd')
    })
  })

  it('rejects an unknown environment name', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, abdEntry)

      const result = await runBrowserSet({
        workspace,
        project: 'kdocs',
        name: 'abd',
        from,
        envs: 'staging',
      })

      expect(result.ok).toBe(false)
      expect(result.message).toContain('staging')
      expect(result.message).toContain('test')
    })
  })

  it('unbinds environments when the browser is removed', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, abdEntry)
      await runBrowserSet({ workspace, project: 'kdocs', name: 'abd', from, envs: 'test' })

      await runBrowserSet({
        workspace,
        project: 'kdocs',
        name: 'abd',
        from: '',
        remove: true,
      })

      const saved = await loadProject(workspace, 'kdocs')
      expect(saved.envs.test.browser).toBeUndefined()
      expect(saved.browsers).toBeUndefined()
    })
  })
})

describe('attest browser-unbind', () => {
  it('sends an environment back to launching its own browser', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, abdEntry)
      await runBrowserSet({ workspace, project: 'kdocs', name: 'abd', from, envs: 'test' })

      const result = await runBrowserUnbind({ workspace, project: 'kdocs', envs: 'test' })

      expect(result.ok, result.message).toBe(true)
      const saved = await loadProject(workspace, 'kdocs')
      expect(saved.envs.test.browser).toBeUndefined()
      // The entry stays: unbinding is reversible.
      expect(saved.browsers?.abd.mode).toBe('attach')
    })
  })

  it('clears every environment with "all"', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const from = await writeEntry(root, abdEntry)
      await runBrowserSet({ workspace, project: 'kdocs', name: 'abd', from, envs: 'all' })

      await runBrowserUnbind({ workspace, project: 'kdocs', envs: 'all' })

      const saved = await loadProject(workspace, 'kdocs')
      expect(Object.values(saved.envs).every((env) => env.browser === undefined)).toBe(true)
    })
  })

  it('says so when nothing was bound', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)

      const result = await runBrowserUnbind({ workspace, project: 'kdocs', envs: 'test' })

      expect(result.ok).toBe(true)
      expect(result.message).toContain('already launch')
    })
  })

  it('requires an environment name', async () => {
    await withTempDir(async (root) => {
      const workspace = await setupProject(root)
      const result = await runBrowserUnbind({ workspace, project: 'kdocs', envs: '  ' })

      expect(result.ok).toBe(false)
      expect(result.message).toContain('at least one environment')
    })
  })
})

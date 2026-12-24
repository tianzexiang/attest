import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runEnvSet } from '../src/commands/env-set'
import { loadProject } from '../src/config'
import type { ProjectConfig } from '../src/types'
import { withTempDir } from './helpers/temp'
import { makeWorkspace } from './helpers/workspace'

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

async function setupProject(root: string): Promise<{ workspaceDir: string; projectDir: string }> {
  const { workspaceDir, projectDir } = await makeWorkspace(root, ['kdocs'])
  await writeFile(join(projectDir, 'project.json'), `${JSON.stringify(baseProject(), null, 2)}\n`)
  return { workspaceDir, projectDir }
}describe('env branch', () => {
  it('stores the build branch on the environment so evidence can name it', async () => {
    await withTempDir(async (root) => {
      const { workspaceDir, projectDir } = await setupProject(root)
      const from = join(root, 'entry.json')
      await writeFile(
        from,
        `${JSON.stringify({
          tier: 'test',
          url: 'https://365.kdocs.cn',
          branch: 'kdocs-amd-feat-db-cowork-selection-ai-entry',
        })}\n`,
      )

      const result = await runEnvSet({ workspace: workspaceDir, project: 'kdocs', env: 'test', from, replace: true })
      expect(result.code).toBe('OK')

      const project = await loadProject(workspaceDir, 'kdocs')
      expect(project.envs.test!.branch).toBe('kdocs-amd-feat-db-cowork-selection-ai-entry')
    })
  })

  it('rejects an empty branch instead of silently dropping it', async () => {
    await withTempDir(async (root) => {
      const { workspaceDir } = await setupProject(root)
      const from = join(root, 'entry.json')
      await writeFile(
        from,
        `${JSON.stringify({ tier: 'test', url: 'https://365.kdocs.cn', branch: '   ' })}\n`,
      )

      const result = await runEnvSet({ workspace: workspaceDir, project: 'kdocs', env: 'test', from, replace: true })
      expect(result.ok).toBe(false)
      expect(result.message).toMatch(/branch/i)
    })
  })
})

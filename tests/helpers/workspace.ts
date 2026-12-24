import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProjectConfig, Workspace } from '../../src/types'

export const defaultProject = (project = 'kdocs'): ProjectConfig => ({
  tool: 'attest',
  project,
  codeDir: '../code',
  envs: {
    local: {
      tier: 'dev',
      url: 'http://127.0.0.1:3000',
      proxy: 'http://127.0.0.1:8899',
    },
    test: {
      tier: 'test',
      url: 'https://www.kdocs.cn/l/test',
      proxy: 'http://127.0.0.1:8899',
    },
    prod: {
      tier: 'prod',
      url: 'https://www.kdocs.cn/l/prod',
    },
  },
  defaultEnv: 'test',
  loginUrl: 'https://account.wps.cn',
  testDir: 'tests',
  caseDir: 'cases',
})

export async function makeWorkspace(
  root: string,
  projects: string[] = ['kdocs'],
): Promise<{ workspaceDir: string; projectDir: string }> {
  const workspaceDir = join(root, '.attest')
  const workspace: Workspace = {
    tool: 'attest',
    workspaceVersion: 1,
    projects,
  }
  await mkdir(join(workspaceDir, 'projects'), { recursive: true })
  await writeFile(join(workspaceDir, 'workspace.json'), `${JSON.stringify(workspace, null, 2)}\n`)
  const first = projects[0] ?? 'kdocs'
  const projectDir = join(workspaceDir, 'projects', first)
  await mkdir(join(projectDir, 'cases'), { recursive: true })
  await mkdir(join(projectDir, 'tests'), { recursive: true })
  await writeFile(
    join(projectDir, 'project.json'),
    `${JSON.stringify(defaultProject(first), null, 2)}\n`,
  )
  return { workspaceDir, projectDir }
}

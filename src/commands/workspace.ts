import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ok } from '../core/result'
import type { AttestResult } from '../types'
import { loadWorkspace, projectDir, resolveWorkspace } from '../workspace'

export interface WorkspaceOptions {
  workspace?: string
  json?: boolean
}

/** Reports the resolved workspace, its version, and each registered project. */
export async function runWorkspace(
  options: WorkspaceOptions = {},
): Promise<AttestResult<unknown>> {
  const workspaceDir = resolveWorkspace(options.workspace)
  const workspace = loadWorkspace(workspaceDir)
  const projects = workspace.projects.map((name) => {
    const dir = projectDir(workspaceDir, name)
    return { name, dir, configured: existsSync(join(dir, 'project.json')) }
  })

  return ok(
    { workspace: workspaceDir, version: workspace.workspaceVersion, projects },
    `workspace ${workspaceDir} (v${workspace.workspaceVersion}, ${projects.length} project(s))`,
  )
}

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ok } from '../core/result'
import type { AttestResult } from '../types'
import { loadWorkspace, projectDir, resolveWorkspace } from '../workspace'

export interface ListOptions {
  workspace?: string
  json?: boolean
}

/** Lists the projects registered in the workspace marker. */
export async function runList(options: ListOptions = {}): Promise<AttestResult<unknown>> {
  const workspaceDir = resolveWorkspace(options.workspace)
  const workspace = loadWorkspace(workspaceDir)
  const details = workspace.projects.map((name) => {
    const dir = projectDir(workspaceDir, name)
    return { name, dir, configured: existsSync(join(dir, 'project.json')) }
  })

  return ok(
    { workspace: workspaceDir, projects: workspace.projects, details },
    workspace.projects.length === 0
      ? `workspace ${workspaceDir} has no projects; run "attest init" to add one`
      : `workspace ${workspaceDir}: ${workspace.projects.join(', ')}`,
  )
}

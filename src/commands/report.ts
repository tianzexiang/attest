import { loadProject } from '../config'
import { openPath } from '../core/open'
import { fail, ok, toResult } from '../core/result'
import { latestReport } from '../report/report'
import type { AttestResult } from '../types'
import { projectDir, resolveWorkspace } from '../workspace'

export interface ReportOptions {
  workspace?: string
  project: string
  json?: boolean
  open?: boolean
}

export async function runReport(options: ReportOptions): Promise<AttestResult<unknown>> {
  try {
    const workspaceDir = resolveWorkspace(options.workspace)
    const project = await loadProject(workspaceDir, options.project)
    const dir = projectDir(workspaceDir, project.project)

    const latest = await latestReport(dir)
    if (!latest) {
      return fail('NO_TESTS', `no reports for ${project.project}; run attest run first`, {
        type: 'run',
        command: `attest run --project ${project.project}`,
      })
    }

    if (options.open) openPath(latest.report)

    return ok(latest, `report: ${latest.report}`)
  } catch (error) {
    return toResult(error)
  }
}

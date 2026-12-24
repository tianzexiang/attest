import { join } from 'node:path'
import { loadProject } from '../config'
import { fileExists } from '../core/fs'
import { fail, ok, toResult } from '../core/result'
import type { AttestResult, EnvEntry, ProjectConfig } from '../types'
import { projectDir, resolveWorkspace } from '../workspace'

export interface EnvsOptions {
  workspace?: string
  project: string
  /** Show one environment instead of all of them. */
  env?: string
  json?: boolean
}

/** One environment as `attest envs` reports it. */
export interface EnvReport {
  name: string
  tier: EnvEntry['tier']
  url: string
  proxy: string | null
  /** Build branch this environment serves, when recorded; shown on evidence cards. */
  branch: string | null
  cookies: string[]
  health: boolean
  isDefault: boolean
  /** How to bring this environment up, as the team wrote it. */
  setup: {
    summary: string | null
    steps: string[]
    verify: string | null
  }
  /** Which browser this environment runs on, and how to bring it up. */
  browser: {
    name: string | null
    mode: 'launch' | 'attach'
    endpoint: string | null
    setup: {
      summary: string | null
      steps: string[]
      verify: string | null
    }
  }
  /** Whether a login snapshot exists for the default account. */
  stateFile: string
  stateCaptured: boolean
}

function browserReport(project: ProjectConfig, entry: EnvEntry) {
  const name = entry.browser ?? null
  const defined = name === null ? undefined : project.browsers?.[name]
  return {
    name,
    mode: defined?.mode ?? ('launch' as const),
    endpoint: defined?.endpoint ?? null,
    setup: {
      summary: defined?.setup?.summary ?? null,
      steps: defined?.setup?.steps ?? [],
      verify: defined?.setup?.verify ?? null,
    },
  }
}

function report(
  project: ProjectConfig,
  entry: EnvEntry,
  name: string,
  isDefault: boolean,
  stateFile: string,
  captured: boolean,
): EnvReport {
  return {
    name,
    tier: entry.tier,
    url: entry.url,
    proxy: entry.proxy ?? null,
    branch: entry.branch ?? null,
    cookies: Object.keys(entry.cookies ?? {}),
    health: entry.health !== undefined,
    isDefault,
    setup: {
      summary: entry.setup?.summary ?? null,
      steps: entry.setup?.steps ?? [],
      verify: entry.setup?.verify ?? null,
    },
    browser: browserReport(project, entry),
    stateFile,
    stateCaptured: captured,
  }
}

/**
 * Prints the environments a project defines, with the setup notes the team
 * wrote for each one. This is what an agent reads before its first run: which
 * name to use, where it points, how to bring it up, and whether a login
 * snapshot is already there.
 */
export async function runEnvs(options: EnvsOptions): Promise<AttestResult<unknown>> {
  try {
    const workspaceDir = resolveWorkspace(options.workspace)
    const project = await loadProject(workspaceDir, options.project)
    const names = Object.keys(project.envs)
    const selected =
      options.env === undefined || options.env.trim() === ''
        ? names
        : [options.env.trim()]

    const unknown = selected.filter((name) => project.envs[name] === undefined)
    if (unknown.length > 0) {
      return fail(
        'INVALID_CONFIG',
        `unknown environment ${unknown.map((name) => `"${name}"`).join(', ')} for project "${project.project}"; defined: ${names.join(', ')}`,
        { type: 'command', command: `attest envs --project ${project.project}` },
      )
    }

    const dir = projectDir(workspaceDir, project.project)
    const envs: EnvReport[] = []
    for (const name of selected) {
      const stateFile = join(dir, 'state', name, 'default.json')
      envs.push(
        report(
          project,
          project.envs[name],
          name,
          project.defaultEnv === name,
          stateFile,
          await fileExists(stateFile),
        ),
      )
    }

    return ok(
      { workspace: workspaceDir, project: project.project, defaultEnv: project.defaultEnv ?? null, envs },
      `${project.project}: ${envs.map((env) => `${env.name} (${env.tier})`).join(', ')}`,
    )
  } catch (error) {
    return toResult(error)
  }
}

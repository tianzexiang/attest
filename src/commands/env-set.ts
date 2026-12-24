import { readFile } from 'node:fs/promises'
import { loadProject, projectConfigPath, saveProject } from '../config'
import { fileExists } from '../core/fs'
import { AttestError, ok, toResult } from '../core/result'
import { projectDir, resolveWorkspace } from '../workspace'
import type { AttestResult, EnvEntry, ProjectConfig } from '../types'

export interface EnvSetOptions {
  workspace?: string
  project: string
  /** Environment name to create or replace. */
  env: string
  /**
   * A JSON file holding one environment entry, or `-` to read stdin. Taking a
   * file keeps quoting out of the command line, where a Windows shell mangles
   * the JSON long before attest sees it.
   */
  from: string
  /** Set this environment as the project's defaultEnv. */
  makeDefault?: boolean
  /** Ignore an existing entry with the same name and rewrite it. */
  replace?: boolean
  json?: boolean
}

const ENTRY_KEYS = new Set([
  'tier',
  'url',
  'proxy',
  'cookies',
  'cookieDomain',
  'health',
  'setup',
  'branch',
  'browser',
])

async function readEntry(path: string): Promise<unknown> {
  const text =
    path === '-'
      ? await new Promise<string>((resolve, reject) => {
          let buffer = ''
          process.stdin.setEncoding('utf8')
          process.stdin.on('data', (chunk) => {
            buffer += String(chunk)
          })
          process.stdin.on('end', () => resolve(buffer))
          process.stdin.on('error', reject)
        })
      : await readFile(path, 'utf8')

  try {
    return JSON.parse(text)
  } catch (error) {
    throw new AttestError(
      'INVALID_CONFIG',
      `environment definition is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/** Rejects unknown fields so a typo cannot silently drop a setting. */
function assertKnownKeys(value: unknown): asserts value is EnvEntry {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AttestError(
      'INVALID_CONFIG',
      'an environment entry is a JSON object with "tier" and "url"',
    )
  }
  const unknown = Object.keys(value).filter((key) => !ENTRY_KEYS.has(key))
  if (unknown.length > 0) {
    throw new AttestError(
      'INVALID_CONFIG',
      `unknown environment field(s) ${unknown.join(', ')}; allowed: ${[...ENTRY_KEYS].join(', ')}`,
    )
  }
}

/**
 * Writes one environment entry into `project.json` after validating the whole
 * file. This is how an agent records an environment it explored: it reads the
 * code, the proxy, and the login page, then hands the shape here instead of
 * editing JSON by hand and hoping the schema still holds.
 */
export async function runEnvSet(options: EnvSetOptions): Promise<AttestResult<unknown>> {
  try {
    const workspaceDir = resolveWorkspace(options.workspace)
    const project = await loadProject(workspaceDir, options.project)
    const name = options.env.trim()
    if (name === '') {
      throw new AttestError('INVALID_CONFIG', 'an environment name is required')
    }

    const existing = project.envs[name]
    if (existing !== undefined && options.replace !== true) {
      throw new AttestError(
        'INVALID_CONFIG',
        `environment "${name}" already exists in ${projectConfigPath(workspaceDir, project.project)}; pass --replace to rewrite it`,
      )
    }

    const entry = await readEntry(options.from)
    assertKnownKeys(entry)

    const next: ProjectConfig = {
      ...project,
      envs: { ...project.envs, [name]: entry },
      ...(options.makeDefault === true ? { defaultEnv: name } : {}),
    }

    // Save validates the whole file, so a bad entry never reaches disk.
    await saveProject(workspaceDir, project.project, next)

    const stateFile = `${projectDir(workspaceDir, project.project)}/state/${name}/default.json`
    return ok(
      {
        project: project.project,
        env: name,
        replaced: existing !== undefined,
        defaultEnv: next.defaultEnv ?? null,
        entry: next.envs[name],
        stateFile,
        stateCaptured: await fileExists(stateFile),
      },
      `environment "${name}" saved to project.json`,
    )
  } catch (error) {
    return toResult(error)
  }
}

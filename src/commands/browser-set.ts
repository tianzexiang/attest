import { readFile } from 'node:fs/promises'
import { loadProject, projectConfigPath, saveProject } from '../config'
import { AttestError, ok, toResult } from '../core/result'
import type { AttestResult, BrowserEntry, ProjectConfig } from '../types'
import { resolveWorkspace } from '../workspace'

export interface BrowserSetOptions {
  workspace?: string
  project: string
  /** Browser name to create or replace. */
  name: string
  /** JSON file holding one browser entry, or `-` for stdin. */
  from: string
  /**
   * Environments that should use this browser by default. One name, several
   * comma-separated, or `all` for every environment. This is what makes the
   * setup stick: afterwards `attest run --env <env>` needs no `--browser`.
   */
  envs?: string
  /** Wipe the named browsers back to the launch default. */
  remove?: boolean
  /** Ignore an existing entry with the same name and rewrite it. */
  replace?: boolean
  json?: boolean
}

/**
 * Expands the `--envs` value to environment names. `all` covers every
 * environment the project defines; each named one must exist.
 */
export interface BrowserUnbindOptions {
  workspace?: string
  project: string
  /**
   * Environments to send back to a launched browser: one name, several
   * comma-separated, or `all`. Clearing the binding is how a project returns
   * to "just launch one" without deleting the browser entry itself.
   */
  envs: string
  json?: boolean
}

/**
 * Clears the browser binding of the named environments, so they launch a
 * Chromium again. The `browsers` entries stay, ready to be bound again later.
 */
export async function runBrowserUnbind(
  options: BrowserUnbindOptions,
): Promise<AttestResult<unknown>> {
  try {
    const workspaceDir = resolveWorkspace(options.workspace)
    const project = await loadProject(workspaceDir, options.project)
    const names = targets(project, options.envs)
    if (names.length === 0) {
      throw new AttestError('INVALID_CONFIG', 'name at least one environment with --envs')
    }

    const cleared: string[] = []
    const envs = Object.fromEntries(
      Object.entries(project.envs).map(([envName, entry]) => {
        if (!names.includes(envName) || entry.browser === undefined) {
          return [envName, entry]
        }
        cleared.push(envName)
        const { browser: _browser, ...rest } = entry
        return [envName, rest]
      }),
    )

    await saveProject(workspaceDir, project.project, { ...project, envs })

    return ok(
      {
        project: project.project,
        unbound: cleared,
        use: `attest run --project ${project.project} --env ${names[0]} --browser <name>`,
      },
      cleared.length === 0
        ? `${names.join(', ')} already launch their own browser`
        : `${cleared.join(', ')} will launch their own browser again`,
    )
  } catch (error) {
    return toResult(error)
  }
}

function targets(project: ProjectConfig, value: string | undefined): string[] {
  const raw = (value ?? '').trim()
  if (raw === '') return []
  if (raw === 'all') return Object.keys(project.envs)

  const names = raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '')
  const unknown = names.filter((name) => project.envs[name] === undefined)
  if (unknown.length > 0) {
    throw new AttestError(
      'INVALID_CONFIG',
      `unknown environment ${unknown.map((name) => `"${name}"`).join(', ')}; defined: ${Object.keys(project.envs).join(', ')}`,
    )
  }
  return names
}

const ENTRY_KEYS = new Set(['mode', 'endpoint', 'setup'])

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
      `browser definition is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

function assertKnownKeys(value: unknown): asserts value is BrowserEntry {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AttestError(
      'INVALID_CONFIG',
      'a browser entry is a JSON object with "mode" ("launch" or "attach")',
    )
  }
  const unknown = Object.keys(value).filter((key) => !ENTRY_KEYS.has(key))
  if (unknown.length > 0) {
    throw new AttestError(
      'INVALID_CONFIG',
      `unknown browser field(s) ${unknown.join(', ')}; allowed: ${[...ENTRY_KEYS].join(', ')}`,
    )
  }
}

/**
 * Records how to reach a browser that already runs, so `attest run` can reuse
 * it by name. Same contract as `attest env-set`: validate the whole file, never
 * leave a half-written config behind.
 */
export async function runBrowserSet(options: BrowserSetOptions): Promise<AttestResult<unknown>> {
  try {
    const workspaceDir = resolveWorkspace(options.workspace)
    const project = await loadProject(workspaceDir, options.project)
    const name = options.name.trim()
    if (name === '') {
      throw new AttestError('INVALID_CONFIG', 'a browser name is required')
    }

    const defined = project.browsers ?? {}
    const existing = defined[name]

    if (options.remove === true) {
      if (existing === undefined) {
        throw new AttestError(
          'INVALID_CONFIG',
          `browser "${name}" is not defined in ${projectConfigPath(workspaceDir, project.project)}`,
        )
      }
      const remaining = { ...defined }
      delete remaining[name]
      // Drop the binding too, so no environment points at a browser that is
      // no longer defined.
      const envs = Object.fromEntries(
        Object.entries(project.envs).map(([envName, entry]) => [
          envName,
          entry.browser === name ? { ...entry, browser: undefined } : entry,
        ]),
      )
      const next: ProjectConfig = {
        ...project,
        envs: envs as ProjectConfig['envs'],
        ...(Object.keys(remaining).length === 0 ? {} : { browsers: remaining }),
      }
      if (Object.keys(remaining).length === 0 && next.browsers !== undefined) {
        delete next.browsers
      }
      await saveProject(workspaceDir, project.project, next)
      return ok({ project: project.project, browser: name, removed: true }, `browser "${name}" removed`)
    }

    if (existing !== undefined && options.replace !== true) {
      throw new AttestError(
        'INVALID_CONFIG',
        `browser "${name}" already exists in ${projectConfigPath(workspaceDir, project.project)}; pass --replace to rewrite it`,
      )
    }

    const entry = await readEntry(options.from)
    assertKnownKeys(entry)
    if (entry.mode === 'attach' && (entry.endpoint ?? '').trim() === '') {
      throw new AttestError(
        'INVALID_CONFIG',
        `browser "${name}" is mode "attach" and needs "endpoint" (a CDP URL such as http://127.0.0.1:9500)`,
      )
    }

    const bound = targets(project, options.envs)
    const envs =
      bound.length === 0
        ? project.envs
        : Object.fromEntries(
            Object.entries(project.envs).map(([envName, value]) => [
              envName,
              bound.includes(envName) ? { ...value, browser: name } : value,
            ]),
          )

    const next: ProjectConfig = {
      ...project,
      envs,
      browsers: { ...defined, [name]: entry },
    }
    await saveProject(workspaceDir, project.project, next)

    return ok(
      {
        project: project.project,
        browser: name,
        boundEnvs: bound,
        entry: next.browsers?.[name],
        use:
          bound.length > 0
            ? `attest run --project ${project.project} --env ${bound[0]}`
            : `attest run --project ${project.project} --env <env> --browser ${name}`,
      },
      bound.length > 0
        ? `browser "${name}" saved and bound to ${bound.join(', ')}`
        : `browser "${name}" saved to project.json`,
    )
  } catch (error) {
    return toResult(error)
  }
}

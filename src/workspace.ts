import { existsSync, readFileSync, renameSync } from 'node:fs'
import { appendFile, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { ensureDir, fileExists, writeJsonAtomic } from './core/fs'
import { AttestError } from './core/result'
import type { Workspace } from './types'

export const WORKSPACE_DIR_NAME = '.attest'
export const WORKSPACE_FILE_NAME = 'workspace.json'

/** Runtime artifacts that must never be committed. */
const GITIGNORE_LINES = [
  '# attest runtime artifacts',
  'node_modules/',
  'projects/*/reports/',
  'projects/*/state/',
  'projects/*/logs/',
  'projects/*/screenshots/tmp/',
  'projects/*/node_modules/',
  'projects/*/.e2e/',
  'logs/',
  'cache/',
] as const

/** Workspace directory name before attest 0.2; discovery migrates it to `.attest/`. */
export const LEGACY_WORKSPACE_DIR_NAME = 'attest-workspace'

/** The marker path inside a workspace directory. */
function workspaceMarker(workspaceDir: string): string {
  return join(workspaceDir, WORKSPACE_FILE_NAME)
}

/** True when `dir` itself holds a workspace marker. */
function isWorkspaceDir(dir: string): boolean {
  return existsSync(workspaceMarker(dir))
}

/**
 * Renames a pre-0.2 `attest-workspace/` to `.attest/` so existing checkouts
 * keep working after the rename. Runs once per parent: a modern directory
 * already in place, or a missing legacy marker, makes it a no-op. A failed
 * rename (a locked tree) is ignored — discovery then falls back to using the
 * legacy directory as-is, so nothing is ever lost.
 */
function migrateLegacyWorkspace(parentDir: string): boolean {
  const legacy = join(parentDir, LEGACY_WORKSPACE_DIR_NAME)
  const modern = join(parentDir, WORKSPACE_DIR_NAME)
  if (
    !existsSync(workspaceMarker(legacy)) ||
    existsSync(workspaceMarker(modern))
  ) {
    return false
  }
  try {
    renameSync(legacy, modern)
    return true
  } catch {
    return false
  }
}

/**
 * Walks upward from `startDir` looking for `.attest/workspace.json`,
 * migrating a legacy `attest-workspace/` on the way. Returns the workspace
 * directory, or null when none exists.
 */
export function findWorkspace(startDir: string = process.cwd()): string | null {
  let current = resolve(startDir)
  for (;;) {
    if (basename(current) === WORKSPACE_DIR_NAME && isWorkspaceDir(current)) {
      return current
    }
    migrateLegacyWorkspace(current)
    const nested = join(current, WORKSPACE_DIR_NAME)
    if (isWorkspaceDir(nested)) {
      return nested
    }
    const legacyNested = join(current, LEGACY_WORKSPACE_DIR_NAME)
    if (isWorkspaceDir(legacyNested)) {
      return legacyNested
    }
    const parent = dirname(current)
    if (parent === current) {
      return null
    }
    current = parent
  }
}

/**
 * Resolves the workspace directory to use: an explicit `--workspace` wins,
 * then discovery walks upward from `startDir`. Throws WORKSPACE_NOT_FOUND
 * when nothing exists.
 */
export function resolveWorkspace(
  explicit?: string,
  startDir: string = process.cwd(),
): string {
  if (explicit !== undefined && explicit.trim() !== '') {
    const dir = resolve(explicit)
    if (isWorkspaceDir(dir)) {
      return dir
    }
    const nested = join(dir, WORKSPACE_DIR_NAME)
    if (isWorkspaceDir(nested)) {
      return nested
    }
    throw new AttestError(
      'WORKSPACE_NOT_FOUND',
      `no attest workspace at ${dir}: expected ${WORKSPACE_FILE_NAME} in that directory or in ${WORKSPACE_DIR_NAME}/; run "attest init --workspace ${dir}" first`,
      { type: 'command', command: `attest init --workspace "${dir}"` },
    )
  }

  const found = findWorkspace(startDir)
  if (found !== null) {
    return found
  }
  throw new AttestError(
    'WORKSPACE_NOT_FOUND',
    `no ${WORKSPACE_DIR_NAME}/${WORKSPACE_FILE_NAME} found from ${resolve(startDir)} upward; run "attest init" to create a workspace`,
    { type: 'command', command: 'attest init' },
  )
}

/**
 * Reads and validates a workspace marker. A missing marker is
 * WORKSPACE_NOT_FOUND; a marker that is not an attest v1 workspace (including
 * malformed JSON) is WORKSPACE_CONFLICT. Both the workspace directory and its
 * parent are accepted.
 */
export function loadWorkspace(workspaceDir: string): Workspace {
  let dir = resolve(workspaceDir)
  let marker = workspaceMarker(dir)
  if (!existsSync(marker)) {
    const nested = join(dir, WORKSPACE_DIR_NAME)
    if (isWorkspaceDir(nested)) {
      dir = nested
      marker = workspaceMarker(dir)
    }
  }

  let rawText: string
  try {
    rawText = readFileSync(marker, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new AttestError(
        'WORKSPACE_NOT_FOUND',
        `no workspace marker at ${marker}; run "attest init" to create a workspace`,
        { type: 'command', command: 'attest init' },
      )
    }
    throw new AttestError(
      'WORKSPACE_CONFLICT',
      `cannot read workspace marker ${marker}: ${error instanceof Error ? error.message : String(error)}; repair or remove ${WORKSPACE_FILE_NAME}`,
    )
  }

  let raw: unknown
  try {
    raw = JSON.parse(rawText)
  } catch (error) {
    throw new AttestError(
      'WORKSPACE_CONFLICT',
      `${marker} is not valid JSON (${error instanceof Error ? error.message : String(error)}); repair or remove ${WORKSPACE_FILE_NAME}`,
    )
  }

  if (
    typeof raw !== 'object' ||
    raw === null ||
    (raw as { tool?: unknown }).tool !== 'attest'
  ) {
    throw new AttestError(
      'WORKSPACE_CONFLICT',
      `${marker} is not an attest workspace (expected tool "attest"); remove or repair ${WORKSPACE_FILE_NAME} before running attest`,
    )
  }
  if ((raw as { workspaceVersion?: unknown }).workspaceVersion !== 1) {
    throw new AttestError(
      'WORKSPACE_CONFLICT',
      `${marker} has an unsupported workspace version (expected 1); upgrade attest or recreate the workspace with "attest init"`,
    )
  }
  const projects = (raw as { projects?: unknown }).projects
  if (!Array.isArray(projects) || projects.some((item) => typeof item !== 'string')) {
    throw new AttestError(
      'WORKSPACE_CONFLICT',
      `${marker} has an invalid "projects" list (expected an array of project names); remove or repair ${WORKSPACE_FILE_NAME}`,
    )
  }

  return { tool: 'attest', workspaceVersion: 1, projects: [...projects] as string[] }
}

/**
 * Creates `.attest/workspace.json` and `.attest/projects/` under `dir`.
 * under `dir`. Directory shapes already recognized as a workspace are used
 * as-is, and repeated calls are idempotent. An existing marker is never
 * overwritten: a conflicting marker raises WORKSPACE_CONFLICT.
 */
export async function createWorkspace(
  dir: string,
): Promise<{ workspaceDir: string; workspace: Workspace }> {
  const base = resolve(dir)
  migrateLegacyWorkspace(base)
  let workspaceDir: string
  if (isWorkspaceDir(base)) {
    workspaceDir = base
  } else if (isWorkspaceDir(join(base, WORKSPACE_DIR_NAME))) {
    workspaceDir = join(base, WORKSPACE_DIR_NAME)
  } else if (basename(base) === WORKSPACE_DIR_NAME) {
    workspaceDir = base
  } else {
    workspaceDir = join(base, WORKSPACE_DIR_NAME)
  }

  await ensureDir(join(workspaceDir, 'projects'))

  if (isWorkspaceDir(workspaceDir)) {
    return { workspaceDir, workspace: loadWorkspace(workspaceDir) }
  }

  const workspace: Workspace = { tool: 'attest', workspaceVersion: 1, projects: [] }
  await writeJsonAtomic(workspaceMarker(workspaceDir), workspace)
  return { workspaceDir, workspace }
}

/**
 * Keeps captured login credentials and the shared dependency tree out of git.
 * A new workspace gets the whole block; an existing .gitignore only receives
 * the lines it is missing, so upgrades add `node_modules/` without duplicates.
 */
export async function ensureWorkspaceGitignore(workspaceDir: string): Promise<void> {
  const path = join(workspaceDir, '.gitignore')
  if (!(await fileExists(path))) {
    await writeFile(path, `${GITIGNORE_LINES.join('\n')}\n`, 'utf8')
    return
  }

  const existing = await readFile(path, 'utf8')
  const present = new Set(
    existing
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== ''),
  )
  const missing = GITIGNORE_LINES.filter((line) => !present.has(line))
  if (missing.length === 0) {
    return
  }
  const separator = existing.endsWith('\n') ? '' : '\n'
  await appendFile(path, `${separator}${missing.join('\n')}\n`, 'utf8')
}

/** Adds a project name to the workspace marker once; returns the saved marker. */
export async function registerProject(  workspaceDir: string,
  project: string,
): Promise<Workspace> {
  const workspace = loadWorkspace(workspaceDir)
  if (workspace.projects.includes(project)) {
    return workspace
  }
  workspace.projects.push(project)
  await writeJsonAtomic(workspaceMarker(workspaceDir), workspace)
  return workspace
}

export function projectDir(workspaceDir: string, project: string): string {
  return join(workspaceDir, 'projects', project)
}

/** Absolute path helper for callers that accept relative workspace arguments. */
export function absoluteWorkspacePath(dir: string): string {
  return isAbsolute(dir) ? dir : resolve(dir)
}

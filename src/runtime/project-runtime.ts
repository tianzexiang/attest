import { existsSync, readFileSync } from 'node:fs'
import { lstat, mkdir, readdir, readlink, rm, rmdir, stat, symlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureDir } from '../core/fs'
import { AttestError } from '../core/result'

/** Packages every generated test file and the e2e config import at runtime. */
const RUNTIME_PACKAGES = ['e2e', '@e2e-dev/web', 'playwright', 'ai', '@ai-sdk/openai-compatible'] as const

/** Links older releases created inside each project's node_modules. */
const LEGACY_LINK_NAMES = [...RUNTIME_PACKAGES, 'attest'] as const
const LEGACY_SCOPES = ['@e2e-dev', '@ai-sdk'] as const

/**
 * The package root of the installed tool, used both for template lookup and as
 * the `attest` link target in generated projects. Derived from import.meta.url
 * so a source checkout, a dist build, and a globally installed CLI each point
 * at their own files; process.cwd() is only the last-resort fallback.
 */
export function findToolRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let depth = 0; depth < 8; depth += 1) {
    const manifest = join(dir, 'package.json')
    if (existsSync(manifest)) {
      try {
        const parsed = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: unknown }
        if (parsed.name === 'attest') {
          return dir
        }
      } catch {
        // Not a readable manifest; keep walking.
      }
    }
    const parent = dirname(dir)
    if (parent === dir) {
      break
    }
    dir = parent
  }
  return process.cwd()
}

/**
 * Locates a dependency package the same way Node resolves imports from
 * `fromDir`, so a hoisted install in the skill bundle or a monorepo works
 * without a package-local node_modules.
 */
export function resolvePackageDir(name: string, fromDir: string): string {
  const requireFrom = createRequire(join(fromDir, 'package.json'))
  let entry: string
  try {
    entry = requireFrom.resolve(name)
  } catch {
    throw new AttestError(
      'INTERNAL_ERROR',
      `cannot locate package "${name}" from ${fromDir}; reinstall attest so its dependencies are installed`,
    )
  }
  let dir = dirname(entry)
  for (;;) {
    const manifestPath = join(dir, 'package.json')
    if (existsSync(manifestPath)) {
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { name?: unknown }
        if (manifest.name === name) {
          return dir
        }
      } catch {
        // Not a readable manifest; keep walking.
      }
    }
    const parent = dirname(dir)
    if (parent === dir) {
      break
    }
    dir = parent
  }
  throw new AttestError(
    'INTERNAL_ERROR',
    `cannot locate package "${name}" from ${fromDir}; reinstall attest so its dependencies are installed`,
  )
}

async function createLink(target: string, link: string): Promise<void> {
  // Junctions on Windows need no admin rights and survive ordinary rm.
  await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir')
}

async function linkDir(target: string, link: string): Promise<void> {
  let existing: Awaited<ReturnType<typeof lstat>> | null = null
  try {
    existing = await lstat(link)
  } catch {
    existing = null
  }

  if (existing !== null) {
    if (!existing.isSymbolicLink()) {
      return // A real directory (someone ran npm install here) stays untouched.
    }
    let current: string | null = null
    try {
      current = await readlink(link)
    } catch {
      current = null
    }
    let readable = true
    try {
      await stat(link)
    } catch {
      readable = false
    }
    // Repair dangling links and follow the tool copy that is running now, so a
    // shared workspace tree never keeps resolving a stale install.
    const pointsAtTarget =
      current !== null && resolve(dirname(link), current) === resolve(target)
    if (pointsAtTarget && readable) {
      return
    }
    await rm(link, { force: true })
  }

  await mkdir(dirname(link), { recursive: true })
  try {
    await createLink(target, link)
  } catch (error) {
    // A concurrent run may have created the same link first.
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

/** Removes the links older releases put in one project; real packages stay. */
async function removeLegacyProjectRuntime(projectDir: string): Promise<void> {
  const nodeModules = join(projectDir, 'node_modules')
  try {
    await lstat(nodeModules)
  } catch {
    return
  }

  for (const name of LEGACY_LINK_NAMES) {
    const link = join(nodeModules, name)
    try {
      if ((await lstat(link)).isSymbolicLink()) {
        await rm(link, { force: true })
      }
    } catch {
      // Already gone or unreadable; nothing to clean.
    }
  }

  // Scoped parents can be left empty after their links are removed.
  for (const scope of LEGACY_SCOPES) {
    const scopeDir = join(nodeModules, scope)
    try {
      if ((await readdir(scopeDir)).length === 0) {
        await rmdir(scopeDir)
      }
    } catch {
      // Missing or not empty; fine either way.
    }
  }

  try {
    if ((await readdir(nodeModules)).length === 0) {
      await rmdir(nodeModules)
    }
  } catch {
    // Still holds real packages; leave it alone.
  }
}

async function migrateLegacyProjectRuntime(workspaceDir: string): Promise<void> {
  const projectsRoot = join(workspaceDir, 'projects')
  let entries: string[]
  try {
    entries = await readdir(projectsRoot)
  } catch {
    return
  }

  for (const entry of entries) {
    const dir = join(projectsRoot, entry)
    try {
      if (!(await lstat(dir)).isDirectory()) continue
    } catch {
      continue
    }
    await removeLegacyProjectRuntime(dir)
  }
}

/**
 * Makes every project in a workspace runnable without `npm install`: one
 * node_modules at the workspace root holds links to the tool's own dependency
 * tree. Projects resolve `e2e`, `@e2e-dev/web`, `playwright`, `ai`,
 * `@ai-sdk/openai-compatible`, and `attest` by walking up. Idempotent, and it
 * keeps a real install somewhere in the tree untouched.
 */
export async function ensureWorkspaceRuntime(
  workspaceDir: string,
  toolRoot: string,
): Promise<void> {
  const nodeModules = join(workspaceDir, 'node_modules')
  await ensureDir(nodeModules)

  for (const name of RUNTIME_PACKAGES) {
    await linkDir(resolvePackageDir(name, toolRoot), join(nodeModules, name))
  }
  await linkDir(toolRoot, join(nodeModules, 'attest'))

  // Older releases linked into each project; drop only those links so
  // everything resolves from the shared tree.
  await migrateLegacyProjectRuntime(workspaceDir)
}

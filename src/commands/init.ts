import { existsSync, readFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { saveProject, projectConfigPath } from '../config'
import { ensureDir, fileExists } from '../core/fs'
import { AttestError, ok } from '../core/result'
import { ensureWorkspaceRuntime, findToolRoot } from '../runtime/project-runtime'
import type { AttestResult, EnvEntry, EnvTier, ProjectConfig } from '../types'
import {
  WORKSPACE_DIR_NAME,
  WORKSPACE_FILE_NAME,
  createWorkspace,
  ensureWorkspaceGitignore,
  findWorkspace,
  projectDir,
  registerProject,
} from '../workspace'

export interface InitOptions {
  workspace?: string
  project?: string
  codeDir?: string
  url?: string
  proxy?: string
  loginUrl?: string
  /** Tier of the environment described by --url; default "test". */
  tier?: EnvTier
  yes?: boolean
  json?: boolean
}

const DEFAULT_URL = 'https://www.kdocs.cn/l/example'
const DEFAULT_LOGIN_URL = 'https://account.wps.cn'
const DEFAULT_PROXY_PORT = '8899'
/** Environment name seeded by --url; other entries are starters to edit. */
const SEEDED_ENV = 'test'
const PROJECT_DIRS = [
  'cases',
  'tests',
  'reports',
  'state',
  'logs',
  'screenshots',
  'screenshots/results',
  'screenshots/tmp',
] as const
const TEMPLATE_FILES = [
  'cases/EXAMPLE.md',
  'tests/EXAMPLE.e2e.ts',
  'tests/_state.ts',
  'e2e.config.ts',
  'package.json',
  'E2E_GUIDE.md',
] as const

/**
 * A starter set that runs after one edit. Each entry keeps its own tier so a
 * production URL cannot be reached by a test command without confirmation;
 * `setup` is where a team writes down how its environment is started.
 */
function starterEnvs(baseUrl: string, proxy: string | null, tier: EnvTier): Record<string, EnvEntry> {
  const proxyNote = proxy ?? 'http://127.0.0.1:8899'
  const verify = `curl -x ${proxyNote} -sS -o /dev/null -w '%{http_code}\\n' ${baseUrl}`

  const envs: Record<string, EnvEntry> = {
    local: {
      tier: 'dev',
      url: baseUrl,
      proxy,
      setup: {
        summary: 'local development build behind the team proxy',
        steps: [
          'start the app dev server in the code directory',
          `point the proxy at ${proxyNote} and select the routing rule`,
        ],
        verify,
      },
    },
    test: {
      tier: 'test',
      url: baseUrl,
      proxy,
      setup: { summary: 'shared test environment', verify },
    },
    prod: {
      tier: 'prod',
      url: baseUrl,
      setup: {
        summary: 'production; running it needs --confirm-prod',
        verify: `curl -sS -o /dev/null -w '%{http_code}\\n' ${baseUrl}`,
      },
    },
  }

  // The entry described by --url carries the requested tier, so `--tier prod`
  // seeds a production entry instead of silently making it a test one.
  envs[SEEDED_ENV] = { ...envs[SEEDED_ENV], tier }
  return envs
}

/** Locates `src/templates/project` in a source checkout or `dist/templates/project` in a build. */
function findTemplateRoot(toolRoot: string): string {
  const candidates = [
    join(toolRoot, 'src', 'templates', 'project'),
    join(toolRoot, 'dist', 'templates', 'project'),
    join(dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'project'),
  ]
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'cases', 'EXAMPLE.md'))) {
      return candidate
    }
  }
  throw new AttestError(
    'INTERNAL_ERROR',
    `attest templates were not found under ${toolRoot}; reinstall attest so src/templates/project is present`,
  )
}

/** Accepts a port, `host:port`, a full URL, or `none`/`direct` and returns a proxy URL or null. */
function normalizeProxy(value: string | undefined): string | null {
  const raw = value?.trim()
  if (raw === undefined || raw === '') {
    return `http://127.0.0.1:${DEFAULT_PROXY_PORT}`
  }
  if (raw.toLowerCase() === 'none' || raw.toLowerCase() === 'direct') {
    return null
  }
  if (/^https?:\/\//i.test(raw)) {
    return raw
  }
  if (/:\d+$/.test(raw)) {
    return `http://${raw}`
  }
  return `http://127.0.0.1:${raw}`
}

/**
 * Resolves the workspace for init, creating one when none exists. An explicit
 * `--workspace` is authoritative: an existing marker (there or in a nested
 * `.attest/`) is reused, otherwise a workspace is created at that
 * path. Without `--workspace`, discovery walks upward from the cwd first.
 */
async function ensureWorkspace(explicit?: string): Promise<string> {
  if (explicit !== undefined && explicit.trim() !== '') {
    const start = resolve(explicit)
    if (existsSync(join(start, WORKSPACE_FILE_NAME))) {
      return start
    }
    const nested = join(start, WORKSPACE_DIR_NAME)
    if (existsSync(join(nested, WORKSPACE_FILE_NAME))) {
      return nested
    }
    return (await createWorkspace(start)).workspaceDir
  }

  const found = findWorkspace(process.cwd())
  if (found !== null) {
    return found
  }
  return (await createWorkspace(process.cwd())).workspaceDir
}

function assertSafeProjectName(project: string): void {
  if (
    project === '' ||
    project === '.' ||
    project === '..' ||
    project.includes('/') ||
    project.includes('\\')
  ) {
    throw new AttestError(
      'INVALID_CONFIG',
      `invalid project name "${project}": use a single directory name without path separators`,
    )
  }
}

async function copyTemplates(
  templateRoot: string,
  projectPath: string,
  replacements: Record<string, string>,
): Promise<void> {
  for (const relative of TEMPLATE_FILES) {
    const source = join(templateRoot, relative)
    const target = join(projectPath, relative)
    if (await fileExists(target)) {
      continue
    }
    let content: string
    try {
      content = await readFile(source, 'utf8')
    } catch (error) {
      throw new AttestError(
        'INTERNAL_ERROR',
        `cannot read template ${source}: ${error instanceof Error ? error.message : String(error)}; reinstall attest`,
      )
    }
    for (const [placeholder, value] of Object.entries(replacements)) {
      content = content.split(placeholder).join(value)
    }
    await ensureDir(dirname(target))
    await writeFile(target, content, 'utf8')
  }
}

export async function runInit(options: InitOptions = {}): Promise<AttestResult<unknown>> {
  const workspaceDir = await ensureWorkspace(options.workspace)
  await ensureWorkspaceGitignore(workspaceDir)

  const requestedProject = options.project?.trim()
  const project =
    requestedProject !== undefined && requestedProject !== ''
      ? requestedProject
      : options.codeDir !== undefined && options.codeDir.trim() !== ''
        ? basename(resolve(options.codeDir))
        : 'kdocs'
  assertSafeProjectName(project)

  const codeDir =
    options.codeDir !== undefined && options.codeDir.trim() !== ''
      ? resolve(options.codeDir)
      : process.cwd()

  const url = options.url?.trim() ?? ''
  if (url === '') {
    process.stderr.write(
      `warning: no --url given; using the placeholder ${DEFAULT_URL}. Edit projects/${project}/project.json before running tests.\n`,
    )
  }
  const baseUrl = url === '' ? DEFAULT_URL : url

  const proxy = normalizeProxy(options.proxy)
  const config: ProjectConfig = {
    tool: 'attest',
    project,
    codeDir,
    envs: starterEnvs(baseUrl, proxy, options.tier ?? 'test'),
    defaultEnv: SEEDED_ENV,
    loginUrl: options.loginUrl?.trim() || DEFAULT_LOGIN_URL,
    testDir: 'tests',
    caseDir: 'cases',
  }

  const projectPath = projectDir(workspaceDir, project)
  for (const dir of PROJECT_DIRS) {
    await ensureDir(join(projectPath, dir))
  }

  const toolRoot = findToolRoot()
  await copyTemplates(findTemplateRoot(toolRoot), projectPath, {
    __PROJECT_NAME__: project,
  })
  await ensureWorkspaceRuntime(workspaceDir, toolRoot)

  await saveProject(workspaceDir, project, config)
  await registerProject(workspaceDir, project)

  return ok(
    {
      workspace: workspaceDir,
      project: projectPath,
      config: projectConfigPath(workspaceDir, project),
    },
    `initialized project "${project}" at ${projectPath}`,
  )
}

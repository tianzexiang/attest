import { join } from 'node:path'
import { z } from 'zod'
import { fileExists, readJson, writeJsonAtomic } from './core/fs'
import { AttestError } from './core/result'
import { ENV_TIERS, type EnvEntry, type ProjectConfig } from './types'

const urlSchema = z.string().trim().url('must be a valid URL')

const healthSchema = z.object({
  url: urlSchema,
  expect: z.string().min(1).optional(),
  expectStatus: z.number().int().min(100).max(599).optional(),
})

const setupSchema = z.object({
  summary: z.string().trim().min(1).optional(),
  steps: z.array(z.string().trim().min(1)).optional(),
  verify: z.string().trim().min(1).optional(),
})

const envSchema = z.object({
  tier: z.enum(ENV_TIERS as unknown as [string, ...string[]], {
    errorMap: () => ({ message: `must be one of ${ENV_TIERS.join(', ')}` }),
  }),
  url: urlSchema,
  proxy: urlSchema.nullable().optional(),
  cookies: z.record(z.string(), z.string()).optional(),
  cookieDomain: z.string().trim().min(1).optional(),
  health: healthSchema.optional(),
  setup: setupSchema.optional(),
  branch: z.string().trim().min(1, 'branch must be a non-empty string').optional(),
  browser: z.string().trim().min(1).optional(),
})

const browserSchema = z.object({
  mode: z.enum(['launch', 'attach'], {
    errorMap: () => ({ message: 'must be "launch" or "attach"' }),
  }),
  endpoint: urlSchema.optional(),
  setup: setupSchema.optional(),
})

const modelSchema = z.object({
  name: z.string().trim().min(1, 'must be a non-empty model name'),
  baseURL: urlSchema,
  apiKeyEnv: z.string().trim().min(1, 'must be a non-empty env var name').optional(),
})

const projectSchema = z.object({
  tool: z.literal('attest', {
    errorMap: () => ({ message: 'must be "attest"' }),
  }),
  project: z.string().trim().min(1, 'must be a non-empty project name'),
  codeDir: z.string().trim().min(1, 'must be a non-empty path'),
  envs: z
    .record(z.string().trim().min(1), envSchema)
    .refine((value) => Object.keys(value).length > 0, 'must define at least one environment'),
  defaultEnv: z.string().trim().min(1).optional(),
  loginUrl: urlSchema,
  testDir: z.string().trim().min(1, 'must be a non-empty path'),
  caseDir: z.string().trim().min(1, 'must be a non-empty path'),
  accounts: z.record(z.string().trim().min(1), z.object({ note: z.string().optional() })).optional(),
  browsers: z.record(z.string().trim().min(1), browserSchema).optional(),
  model: modelSchema.optional(),
})

export function projectConfigPath(workspaceDir: string, project: string): string {
  return join(workspaceDir, 'projects', project, 'project.json')
}

export async function loadProject(
  workspaceDir: string,
  project: string,
): Promise<ProjectConfig> {
  const path = projectConfigPath(workspaceDir, project)
  if (!(await fileExists(path))) {
    throw new AttestError(
      'INVALID_CONFIG',
      `no project config at ${path}; run "attest init --project ${project}" to create it`,
      { type: 'command', command: `attest init --project ${project}` },
    )
  }
  return validateProject(await readJson<unknown>(path), project)
}

export async function saveProject(
  workspaceDir: string,
  project: string,
  config: ProjectConfig,
): Promise<void> {
  await writeJsonAtomic(projectConfigPath(workspaceDir, project), validateProject(config, project))
}

/**
 * Validates a `project.json` value. Every field is required (except `health`);
 * anything else raises INVALID_CONFIG with the failing field paths so an agent
 * can repair the file without guessing.
 */
export function validateProject(raw: unknown, expectedProject?: string): ProjectConfig {
  const parsed = projectSchema.safeParse(raw)
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.length > 0 ? issue.path.join('.') : '(root)'}: ${issue.message}`)
      .join('; ')
    throw new AttestError(
      'INVALID_CONFIG',
      `invalid project config${expectedProject === undefined ? '' : ` for "${expectedProject}"`}: ${issues}. Fix project.json or run "attest init" again`,
    )
  }

  const config = parsed.data as ProjectConfig
  if (expectedProject !== undefined && config.project !== expectedProject) {
    throw new AttestError(
      'INVALID_CONFIG',
      `invalid project config: project.json names project "${config.project}" but lives in projects/${expectedProject}; set "project" to "${expectedProject}" or move the directory`,
    )
  }
  if (config.defaultEnv !== undefined && config.envs[config.defaultEnv] === undefined) {
    throw new AttestError(
      'INVALID_CONFIG',
      `invalid project config: defaultEnv "${config.defaultEnv}" is not one of the defined environments (${Object.keys(config.envs).join(', ')})`,
    )
  }
  return config
}

/** Environment names in the order they appear in the file. */
export function envNames(project: ProjectConfig): string[] {
  return Object.keys(project.envs)
}

/**
 * Picks the environment to use: the explicit name, else `defaultEnv`, else the
 * only defined one. Naming an environment the project does not define is a
 * config error that lists what is available, so an agent can repair the call.
 */
export function resolveEnvEntry(
  project: ProjectConfig,
  env?: string,
): { name: string; entry: EnvEntry } {
  const available = envNames(project)
  const requested = env?.trim()
  const name =
    requested !== undefined && requested !== ''
      ? requested
      : (project.defaultEnv ?? (available.length === 1 ? available[0] : undefined))

  if (name === undefined) {
    throw new AttestError(
      'INVALID_CONFIG',
      `no --env given and project "${project.project}" defines several environments (${available.join(', ')}); pick one or set "defaultEnv" in project.json`,
    )
  }
  const entry = project.envs[name]
  if (entry === undefined) {
    throw new AttestError(
      'INVALID_CONFIG',
      `unknown environment "${name}" for project "${project.project}"; defined: ${available.join(', ')}`,
    )
  }
  return { name, entry }
}

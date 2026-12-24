import { createHash } from 'node:crypto'
import { resolveEnvEntry } from '../config'
import { AttestError } from '../core/result'
import type {
  EnvEntry,
  EnvTier,
  ProjectConfig,
  StoredCookie,
} from '../types'

/**
 * Where the browser for this run comes from, already resolved: a named entry
 * from the project, or the launch default when nothing names one.
 */
export interface BrowserPlan {
  /** `launch` starts a Chromium; `attach` borrows a running one. */
  mode: 'launch' | 'attach'
  /** Name from project.json's `browsers`, when one was used. */
  name?: string
  endpoint?: string
  setup?: { summary?: string; steps?: string[]; verify?: string }
}

/**
 * Everything a run needs to know about where it is going. Resolved once from
 * `project.json` plus the command line, then passed down; nothing below this
 * point reads the config's environment shape.
 */
export interface RunContext {
  project: string
  env: string
  tier: EnvTier
  baseUrl: string
  proxy: string | null
  /** Build branch this environment serves, when the entry records one. */
  branch?: string
  /** Cookies the environment forces onto every run (grayscale switches). */
  extraCookies: StoredCookie[]
  loginUrl: string
  accounts: string[]
  /** Identifies the configuration a snapshot belongs to. */
  fingerprint: string
  browser: BrowserPlan
}

/**
 * Turns an environment entry into the cookies a run must carry. The domain is
 * the exact host of the environment URL unless `cookieDomain` widens it, so a
 * switch is not silently written to a domain the app never reads.
 */
export function envCookies(entry: EnvEntry): StoredCookie[] {
  const cookies = entry.cookies
  if (cookies === undefined || Object.keys(cookies).length === 0) {
    return []
  }

  let host: string
  try {
    host = new URL(entry.url).hostname
  } catch {
    throw new AttestError(
      'INVALID_CONFIG',
      `cannot scope environment cookies: ${entry.url} is not a valid URL`,
    )
  }

  const domain = entry.cookieDomain ?? host

  return Object.entries(cookies).map(([name, value]) => ({
    name,
    value,
    domain,
    path: '/',
  }))
}

/** Identifies a snapshot by the traffic destination it was captured for. */
export function envFingerprint(input: {
  baseUrl: string
  proxy: string | null
  marker?: string
}): string {
  const material = `${input.baseUrl}|${input.proxy ?? ''}|${input.marker ?? ''}`
  return createHash('sha256').update(material, 'utf8').digest('hex')
}

export interface ResolveContextOptions {
  project: ProjectConfig
  env?: string
  accounts?: string[]
  /** Name from `project.json`'s `browsers`, or `launch`/`attach` inline. */
  browser?: string
  /** One-off CDP endpoint that wins over the configured browser. */
  cdpEndpoint?: string
}

/**
 * Picks the browser a run should use. Precedence, highest first: an explicit
 * `--cdp` endpoint, an explicit `--browser` name, the environment's own
 * `browser`, then a launched Chromium. Naming something that does not exist is
 * an error that lists what is defined, so an agent can repair the call.
 */
export function resolveBrowser(
  project: ProjectConfig,
  entry: EnvEntry,
  requested?: string,
  cdpEndpoint?: string,
): BrowserPlan {
  if (cdpEndpoint !== undefined && cdpEndpoint.trim() !== '') {
    return { mode: 'attach', endpoint: cdpEndpoint.trim() }
  }

  const name = requested?.trim() || entry.browser?.trim() || ''
  if (name === '') {
    return { mode: 'launch' }
  }
  if (name === 'launch' || name === 'attach') {
    // The two modes are usable as bare names, but `attach` needs an endpoint.
    if (name === 'attach') {
      throw new AttestError(
        'INVALID_CONFIG',
        'browser "attach" needs an endpoint; define a named browser with mode "attach" and an endpoint in project.json, or pass --cdp <endpoint>',
      )
    }
    return { mode: 'launch' }
  }

  const defined = project.browsers?.[name]
  if (defined === undefined) {
    const available = Object.keys(project.browsers ?? {})
    throw new AttestError(
      'INVALID_CONFIG',
      `unknown browser "${name}" for project "${project.project}"; project.json defines ${available.length > 0 ? available.join(', ') : '(none, so the browser is launched)'}`,
    )
  }
  return {
    mode: defined.mode,
    name,
    ...(defined.endpoint === undefined ? {} : { endpoint: defined.endpoint }),
    ...(defined.setup === undefined ? {} : { setup: defined.setup }),
  }
}

export function resolveContext(options: ResolveContextOptions): RunContext {
  const { project } = options
  const { name, entry } = resolveEnvEntry(project, options.env)

  const accounts =
    options.accounts !== undefined && options.accounts.length > 0
      ? options.accounts.filter((account) => account.trim() !== '')
      : ['default']
  if (accounts.length === 0) {
    throw new AttestError('INVALID_CONFIG', 'at least one account name is required')
  }
  const duplicate = accounts.find((account, index) => accounts.indexOf(account) !== index)
  if (duplicate !== undefined) {
    throw new AttestError(
      'INVALID_CONFIG',
      `account "${duplicate}" is listed twice; each account is captured and injected once`,
    )
  }
  if (project.accounts !== undefined) {
    const declared = Object.keys(project.accounts)
    const unknown = accounts.filter((account) => project.accounts?.[account] === undefined)
    if (unknown.length > 0) {
      // Naming the fix matters here: with accounts declared, a bare run uses
      // "default", which the project may not have listed.
      throw new AttestError(
        'INVALID_CONFIG',
        `unknown account ${unknown.map((account) => `"${account}"`).join(', ')} for project "${project.project}"; project.json declares ${declared.join(', ')}. Pass --account <name> or add the name to project.json's accounts`,
        {
          type: 'command',
          command: `attest run --project ${project.project} --env ${name} --account ${declared[0]}`,
        },
      )
    }
  }

  const browser = resolveBrowser(project, entry, options.browser, options.cdpEndpoint)
  if (browser.mode === 'attach' && browser.endpoint === undefined) {
    throw new AttestError(
      'INVALID_CONFIG',
      `browser "${browser.name ?? 'attach'}" is mode "attach" but has no endpoint; add "endpoint" to its entry in project.json`,
    )
  }

  const proxy = entry.proxy ?? null
  return {
    project: project.project,
    env: name,
    tier: entry.tier,
    baseUrl: entry.url,
    proxy,
    ...(entry.branch ? { branch: entry.branch } : {}),
    extraCookies: envCookies(entry),
    loginUrl: project.loginUrl,
    accounts,
    fingerprint: envFingerprint({ baseUrl: entry.url, proxy }),
    browser,
  }
}

/**
 * Refuses to run against a production-tier environment without an explicit
 * confirmation. The check lives here, next to the tier, so every caller that
 * builds a context gets it without restating the rule.
 *
 * `command` is the subcommand the caller is about to perform (`run` or
 * `login`), so the reported fix is the command that was actually refused
 * rather than a generic one.
 */
export function assertProdConfirmed(
  context: RunContext,
  confirmed: boolean,
  command: 'run' | 'login' = 'run',
): void {
  if (context.tier !== 'prod' || confirmed) {
    return
  }
  throw new AttestError(
    'PROD_CONFIRMATION_REQUIRED',
    `environment "${context.env}" is tier "prod" (${context.baseUrl}); this ${command === 'run' ? 'run visits and may write real data' : 'login opens the real site'}. Add --confirm-prod to the same command to proceed`,
    {
      type: 'command',
      command: `attest ${command} --project ${context.project} --env ${context.env} --confirm-prod`,
    },
  )
}

/** Any environment name the project defines; there is no fixed set. */
export type EnvName = string

/**
 * Safety tier, not a name. `dev` and `test` may be run freely; `prod` needs an
 * explicit confirmation because the run really touches production data.
 */
export type EnvTier = 'dev' | 'test' | 'prod'

export const ENV_TIERS: readonly EnvTier[] = ['dev', 'test', 'prod']

export interface Workspace {
  tool: 'attest'
  workspaceVersion: 1
  projects: string[]
}

export interface HealthCheck {
  url: string
  expect?: string
  expectStatus?: number
}

/**
 * How a human or agent gets this environment running before a test run: what
 * it is, which commands start it, and how to verify it is really up. Free-form
 * on purpose so each team describes its own setup without a schema change.
 */
export interface EnvSetup {
  /** One line: what this environment is. */
  summary?: string
  /** Ordered steps that bring it up. */
  steps?: string[]
  /** A command whose success proves the environment is ready. */
  verify?: string
}

/** One named environment: where to send traffic and how it is set up. */
export interface EnvEntry {
  tier: EnvTier
  url: string
  /** HTTP proxy for this environment; null or absent means direct. */
  proxy?: string | null
  /**
   * Cookies forced onto every run of this environment (grayscale switches,
   * feature flags). Merged after the login snapshot, so they win.
   */
  cookies?: Record<string, string>
  /**
   * Domain the `cookies` are written to. Defaults to the exact host of `url`;
   * widen it (for example to `kdocs.cn`) when the switch has to reach other
   * subdomains the app uses.
   */
  cookieDomain?: string
  health?: HealthCheck
  setup?: EnvSetup
  /**
   * Build branch this environment serves (for example
   * `kdocs-amd-feat-db-cowork-selection-ai-entry`). Recorded so an evidence
   * card can name the branch a screenshot was taken on; a branch is a property
   * of the environment, not of any one case.
   */
  branch?: string
  /** Browser name from `ProjectConfig.browsers`; absent means launch one. */
  browser?: string
}

/**
 * Where the browser for a run comes from. `launch` starts a fresh Chromium
 * behind the environment's proxy; `attach` borrows one that is already running
 * and leaves it running.
 */
export interface BrowserEntry {
  mode: 'launch' | 'attach'
  /** CDP endpoint for `attach`; ignored for `launch`. */
  endpoint?: string
  /**
   * How a human or agent brings this browser up and checks it: the same shape
   * as an environment's setup, because both answer "how do I get this ready".
   */
  setup?: EnvSetup
}

/** Optional notes about the accounts a project uses, keyed by account name. */
export interface AccountNote {
  note?: string
}

/**
 * The model behind TesterArmy's `agent` fixture, wired through the generated
 * e2e config as an OpenAI-compatible endpoint. The API key itself never lives
 * here: `apiKeyEnv` names the shell environment variable that holds it
 * (default `ATTEST_MODEL_API_KEY`).
 */
export interface ModelConfig {
  name: string
  baseURL: string
  apiKeyEnv?: string
}

export interface ProjectConfig {
  tool: 'attest'
  project: string
  codeDir: string
  /** Named environments; at least one. */
  envs: Record<string, EnvEntry>
  /** Environment used when `--env` is omitted. */
  defaultEnv?: string
  loginUrl: string
  testDir: string
  caseDir: string
  accounts?: Record<string, AccountNote>
  /**
   * Browsers the project can run on, keyed by name. `attest run --browser <n>`
   * picks one; an environment may name its own default in `EnvEntry.browser`.
   */
  browsers?: Record<string, BrowserEntry>
  model?: ModelConfig
}

export interface StoredCookie {
  name: string
  value: string
  domain: string
  path: string
  expires?: number
  httpOnly?: boolean
  secure?: boolean
  sameSite?: 'Strict' | 'Lax' | 'None'
}

export interface OriginState {
  origin: string
  localStorage: Record<string, string>
  sessionStorage?: Record<string, string>
}

export interface EnvState {
  version: 1
  project: string
  env: EnvName
  account: string
  baseUrl: string
  proxy: string | null
  fingerprint: string
  capturedAt: string
  cookies: StoredCookie[]
  origins: OriginState[]
}

export interface Failure {
  caseId?: string
  title: string
  error: string
  screenshot?: string
  evidenceScreenshot?: string
  trace?: string
}

export interface CollectedScreenshot {
  kind: 'case' | 'suite' | 'failure'
  category: string
  caseId?: string
  title: string
  path: string
  sourcePath: string
}

export interface RunScreenshots {
  tmpDir: string
  resultsDir: string
  files: CollectedScreenshot[]
}

export interface RunSummary {
  ok: boolean
  code: string
  project: string
  env: EnvName
  report: string
  summary: string
  log?: string
  passed: number
  failed: number
  failures: Failure[]
  screenshots?: RunScreenshots
}

export interface AttestAction {
  type: string
  command?: string
  url?: string
}

export interface AttestResult<T = unknown> {
  ok: boolean
  code: string
  message: string
  data?: T
  action?: AttestAction
}

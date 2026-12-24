import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { delimiter, dirname, join, posix } from 'node:path'
import { ensureDir, fileExists } from '../core/fs'
import { AttestError } from '../core/result'
import { commandExists, runCommand } from '../core/spawn'
import {
  buildEvidenceCards,
  buildReviewSheet,
  buildEvidenceImageSvg,
  inspectScreenshot,
  loadCaseIndex,
  pathToFileSrc,
  type ScreenshotInspection,
} from '../evidence'
import { createReport } from '../report/report'
import {
  caseIdFromTitle,
  collectRunScreenshots,
  ensureScreenshotDirs,
  isFailedStatus,
  isRecord,
} from '../screenshots'
import type { Failure, ProjectConfig, RunSummary } from '../types'
import type { RunContext } from '../env/resolve'
import { writeTesterArmyConfig } from './config'

export interface RunTesterArmyOptions {
  projectDir: string
  /** Workspace root holding the shared `node_modules`; defaults to the project. */
  workspaceDir?: string
  project: ProjectConfig
  /** Resolved destination: environment name, tier, URL, proxy, cookies. */
  context: RunContext
  /** One snapshot per account; the first is also the plain ATTEST_STATE. */
  states: Array<{ account: string; statePath: string }>
  headed?: boolean
  test?: string
  grep?: string[]
  tag?: string[]
  excludeTag?: string[]
  lastFailed?: boolean
  changedSince?: string
  shard?: string
  workers?: string
  retries?: string
  agent?: string[]
  maxFailures?: string
  repeatEach?: string
  noCache?: boolean
  strictCache?: boolean
  aiTrace?: boolean
  debug?: boolean
  actionTimeout?: string
  assertionTimeout?: string
  trace?: string | boolean
  video?: string | boolean
}

interface ParsedRun {
  passed: number
  failed: number
  selected?: number
  failures: Failure[]
}

function lastAttemptError(raw: unknown): string {
  if (!Array.isArray(raw)) return ''
  let message = ''
  for (const attempt of raw) {
    if (isRecord(attempt) && isRecord(attempt.error) && typeof attempt.error.message === 'string') {
      message = attempt.error.message
    }
  }
  return message
}

interface EvidencePaths {
  screenshot?: string
  trace?: string
}

/** Screenshots and traces live under `<output>/results/<result dir>/`. */
function evidencePaths(raw: unknown, resultsDir: string): EvidencePaths {
  if (!Array.isArray(raw)) return {}
  const paths: EvidencePaths = {}

  for (const attempt of raw) {
    if (!isRecord(attempt) || !Array.isArray(attempt.artifacts)) continue
    for (const artifact of attempt.artifacts) {
      if (!isRecord(artifact) || typeof artifact.path !== 'string') continue
      if (artifact.kind === 'screenshot' && paths.screenshot === undefined) {
        paths.screenshot = join(resultsDir, artifact.path)
      }
      if (paths.trace === undefined) {
        const resultDir = artifact.path.split('/')[0] ?? ''
        paths.trace = join(resultsDir, resultDir, 'trace.md')
      }
    }
  }

  return paths
}

function toFailures(raw: unknown): Failure[] {
  if (!Array.isArray(raw)) return []
  return raw.map((entry, index) => {
    if (isRecord(entry)) {
      const caseId = typeof entry.caseId === 'string' ? entry.caseId : undefined
      return {
        caseId,
        title:
          typeof entry.title === 'string' ? entry.title : (caseId ?? `failure ${index + 1}`),
        error: typeof entry.error === 'string' ? entry.error : '',
        screenshot: typeof entry.screenshot === 'string' ? entry.screenshot : undefined,
        trace: typeof entry.trace === 'string' ? entry.trace : undefined,
      }
    }
    return { title: `failure ${index + 1}`, error: String(entry) }
  })
}

/** `report.json` written by `e2e run` into its output directory. */
function parseReportDocument(raw: string, resultsDir: string): ParsedRun | null {
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(value) || !isRecord(value.run)) return null

  const run = value.run
  const summary = isRecord(run.summary) ? run.summary : {}
  const passed = typeof summary.passed === 'number' ? summary.passed : null
  const failed = typeof summary.failed === 'number' ? summary.failed : null
  const selected = typeof summary.selected === 'number' ? summary.selected : undefined
  if (passed === null && failed === null) return null

  const failures: Failure[] = []
  if (Array.isArray(run.results)) {
    for (const result of run.results) {
      if (!isRecord(result) || result.selected === false) continue
      if (!isFailedStatus(result.status)) continue
      const titlePath = Array.isArray(result.titlePath)
        ? result.titlePath.filter((part): part is string => typeof part === 'string')
        : []
      const fallback = typeof result.file === 'string' ? result.file : 'test'
      const title = titlePath.join(' › ') || fallback
      failures.push({
        caseId: caseIdFromTitle(title),
        title,
        error: lastAttemptError(result.attempts),
        ...evidencePaths(result.attempts, resultsDir),
      })
    }
  }
  if (Array.isArray(run.errors)) {
    for (const error of run.errors) {
      if (isRecord(error) && typeof error.message === 'string') {
        failures.push({ title: 'run error', error: error.message })
      }
    }
  }

  return { passed: passed ?? 0, failed: failed ?? failures.length, selected, failures }
}

function parseJsonLine(line: string): ParsedRun | null {
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    return null
  }
  if (!isRecord(value)) return null
  if (typeof value.passed !== 'number' || typeof value.failed !== 'number') return null
  return { passed: value.passed, failed: value.failed, failures: toFailures(value.failures) }
}

/** The fake-e2e (and any simple producer) result shape written as a line of JSON. */
function parseStandardOutput(text: string): ParsedRun | null {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue

    const direct = parseJsonLine(trimmed)
    if (direct) return direct

    const brace = trimmed.indexOf('{')
    if (brace > 0) {
      const embedded = parseJsonLine(trimmed.slice(brace))
      if (embedded) return embedded
    }
  }

  return parseJsonLine(text.trim())
}

function proxyPortOf(proxyUrl: string): string {
  if (!proxyUrl) return ''
  try {
    return new URL(proxyUrl).port
  } catch {
    return ''
  }
}

const CDP_PROBE_TIMEOUT_MS = 5_000

/**
 * Asks a CDP endpoint for its version document. Both `http://` and `ws://`
 * endpoints answer when the `/json/version` path exists; a `ws://` URL is
 * translated to the same probe so a full DevTools URL works too.
 */
export async function probeCdpEndpoint(
  endpoint: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return { ok: false, reason: `${endpoint} is not a URL` }
  }

  const probe =
    url.protocol === 'ws:' || url.protocol === 'wss:'
      ? `${url.protocol === 'ws:' ? 'http' : 'https'}://${url.host}/json/version`
      : `${url.origin}/json/version`

  try {
    const response = await fetch(probe, { signal: AbortSignal.timeout(CDP_PROBE_TIMEOUT_MS) })
    if (!response.ok) {
      return { ok: false, reason: `${probe} returned HTTP ${response.status}` }
    }
    const body = (await response.json()) as { webSocketDebuggerUrl?: unknown }
    if (typeof body.webSocketDebuggerUrl !== 'string') {
      return { ok: false, reason: `${probe} did not return a webSocketDebuggerUrl` }
    }
    return { ok: true }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return { ok: false, reason: `${probe} is unreachable (${detail})` }
  }
}

/**
 * Finds the `e2e` CLI the same way Node resolves the project's imports, so a
 * hoisted install in a monorepo works without a project-local node_modules.
 */
async function resolveE2ECli(projectDir: string): Promise<string | null> {
  try {
    const requireFromProject = createRequire(join(projectDir, 'package.json'))
    const entry = requireFromProject.resolve('e2e')
    let packageDir = dirname(entry)
    for (;;) {
      if (await fileExists(join(packageDir, 'package.json'))) {
        const manifest = JSON.parse(
          await readFile(join(packageDir, 'package.json'), 'utf8'),
        ) as { name?: unknown; bin?: unknown }
        if (manifest.name === 'e2e') {
          const bin =
            typeof manifest.bin === 'string'
              ? manifest.bin
              : isRecord(manifest.bin) && typeof manifest.bin.e2e === 'string'
                ? manifest.bin.e2e
                : null
          if (bin === null) return null
          const cli = join(packageDir, bin)
          return (await fileExists(cli)) ? cli : null
        }
      }
      const parent = dirname(packageDir)
      if (parent === packageDir) return null
      packageDir = parent
    }
  } catch {
    return null
  }
}

async function createRunDir(projectDir: string): Promise<{ runDir: string; name: string }> {
  const reportsDir = join(projectDir, 'reports')
  await ensureDir(reportsDir)

  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  let name = stamp
  let suffix = 1
  while (await fileExists(join(reportsDir, name))) {
    name = `${stamp}-${suffix}`
    suffix += 1
  }

  const runDir = join(reportsDir, name)
  await ensureDir(runDir)
  return { runDir, name }
}

export async function runTesterArmy(options: RunTesterArmyOptions): Promise<RunSummary> {
  const { projectDir, project, context, states } = options
  // The CLI always passes the workspace; a direct caller falls back to the
  // project-local .bin that older layouts used.
  const workspaceDir = options.workspaceDir ?? projectDir

  const e2eCli = await resolveE2ECli(projectDir)
  const binName = process.platform === 'win32' ? 'e2e.cmd' : 'e2e'
  const workspaceBin = join(workspaceDir, 'node_modules', '.bin')
  const projectBin = join(projectDir, 'node_modules', '.bin')
  const hasBinE2E =
    (await fileExists(join(workspaceBin, binName))) ||
    (await fileExists(join(projectBin, binName)))
  const hasPathE2E = e2eCli === null && !hasBinE2E ? await commandExists('e2e') : false

  if (e2eCli === null && !hasBinE2E && !hasPathE2E) {
    throw new AttestError(
      'COMMAND_FAILED',
      `cannot resolve the e2e package from ${projectDir}; run attest run again to relink ${join(workspaceDir, 'node_modules')}, or reinstall the skill with attest install-skill`,
      { type: 'command', command: 'attest install-skill' },
    )
  }

  await writeTesterArmyConfig({ projectDir, project, context })
  const screenshotDirs = await ensureScreenshotDirs(projectDir)

  const proxyUrl = context.proxy ?? ''

  const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
  const inheritedPath = process.env[pathKey]
  const binPath = [workspaceBin, projectBin].join(delimiter)
  const childEnv: NodeJS.ProcessEnv = {
    ATTEST_BASE_URL: context.baseUrl,
    ATTEST_PROXY_URL: proxyUrl,
    ATTEST_PROXY_PORT: proxyPortOf(proxyUrl),
    // One path per account: <name> maps to the snapshot to inject.
    ATTEST_STATES: JSON.stringify(
      Object.fromEntries(states.map((state) => [state.account, state.statePath])),
    ),
    // The first account also lands here, so a single-account test keeps the
    // plain variable it has always used.
    ATTEST_STATE: states[0]?.statePath ?? '',
    ATTEST_ACCOUNT: states.map((state) => state.account).join(','),
    ATTEST_HEADED: options.headed ? '1' : '0',
    ATTEST_PROJECT: project.project,
    ATTEST_PROJECT_DIR: projectDir,
    ATTEST_SCREENSHOT_TMP_DIR: screenshotDirs.tmp,
    ATTEST_SCREENSHOT_RESULTS_DIR: screenshotDirs.results,
    ATTEST_ENV: context.env,
    ATTEST_TIER: context.tier,
    [pathKey]: inheritedPath ? `${binPath}${delimiter}${inheritedPath}` : binPath,
  }
  // Grayscale/feature cookies: written before the snapshot so the snapshot
  // still wins on a name the login itself captured.
  if (context.extraCookies.length > 0) {
    childEnv.ATTEST_ENV_COOKIES = JSON.stringify(context.extraCookies)
  }
  // The resolved browser travels to the generated config, which attaches to
  // it instead of launching one when the plan says so.
  if (context.browser.mode === 'attach') {
    const endpoint = context.browser.endpoint
    if (endpoint === undefined || endpoint.trim() === '') {
      throw new AttestError(
        'INVALID_CONFIG',
        `browser "${context.browser.name ?? 'attach'}" is mode "attach" but has no endpoint; add it in project.json or pass --cdp <endpoint>`,
      )
    }
    // Prove the endpoint answers before spending a run on it. A stale endpoint
    // would otherwise fall through to a freshly launched browser, and the
    // report would name a browser that was never used.
    const reachable = await probeCdpEndpoint(endpoint)
    if (!reachable.ok) {
      throw new AttestError(
        'COMMAND_FAILED',
        `cannot reach the browser at ${endpoint}: ${reachable.reason}. Start it using the browser's setup steps in project.json, or pass --cdp with a live endpoint`,
        { type: 'command', command: `curl -sS ${endpoint}/json/version` },
      )
    }
    childEnv.ATTEST_CDP_ENDPOINT = endpoint
  }

  // The generated e2e config builds the agent's model from these; the key
  // travels under its own env name so it never lands in project.json.
  if (project.model) {
    childEnv.ATTEST_MODEL = project.model.name
    childEnv.ATTEST_MODEL_BASE_URL = project.model.baseURL
    const apiKey = process.env[project.model.apiKeyEnv ?? 'ATTEST_MODEL_API_KEY']
    if (apiKey) childEnv.ATTEST_MODEL_API_KEY = apiKey
  }

  const { runDir, name: runName } = await createRunDir(projectDir)
  const e2eOutputDir = join(runDir, 'e2e')
  const e2eOutputArg = posix.join('reports', runName, 'e2e')

  const runArgs = ['run', '--output', e2eOutputArg]
  if (options.test) runArgs.push(options.test)
  for (const pattern of options.grep ?? []) runArgs.push('--grep', pattern)
  for (const tag of options.tag ?? []) runArgs.push('--tag', tag)
  for (const tag of options.excludeTag ?? []) runArgs.push('--exclude-tag', tag)
  if (options.lastFailed) runArgs.push('--last-failed')
  if (options.changedSince) runArgs.push('--changed-since', options.changedSince)
  if (options.shard) runArgs.push('--shard', options.shard)
  if (options.workers) runArgs.push('--workers', options.workers)
  if (options.retries) runArgs.push('--retries', options.retries)
  for (const name of options.agent ?? []) runArgs.push('--agent', name)
  if (options.maxFailures) runArgs.push('--max-failures', options.maxFailures)
  if (options.repeatEach) runArgs.push('--repeat-each', options.repeatEach)
  if (options.noCache) runArgs.push('--no-cache')
  if (options.strictCache) runArgs.push('--strict-cache')
  if (options.aiTrace) runArgs.push('--ai-trace')
  if (options.debug) runArgs.push('--debug')
  if (options.actionTimeout) runArgs.push('--action-timeout', options.actionTimeout)
  if (options.assertionTimeout) runArgs.push('--assertion-timeout', options.assertionTimeout)
  if (options.trace === true) runArgs.push('--trace')
  else if (typeof options.trace === 'string') runArgs.push('--trace', options.trace)
  if (options.video === true) runArgs.push('--video')
  else if (typeof options.video === 'string') runArgs.push('--video', options.video)
  let command: string
  let args: string[]
  if (e2eCli !== null) {
    command = process.execPath
    args = [e2eCli, ...runArgs]
  } else if (hasBinE2E || hasPathE2E) {
    command = 'e2e'
    args = runArgs
  } else {
    command = 'npx'
    args = ['e2e', ...runArgs]
  }

  const startedAt = new Date().toISOString()
  let result
  try {
    result = await runCommand(command, args, { cwd: projectDir, env: childEnv })
  } catch (error) {
    throw new AttestError(
      'COMMAND_FAILED',
      `failed to run e2e: ${error instanceof Error ? error.message : String(error)}`,
    )
  }

  const commandLine = [command, ...args].join(' ')
  const logPath = join(projectDir, 'logs', `${runName}.log`)
  await ensureDir(dirname(logPath))
  await writeFile(
    logPath,
    [
      `attest run ${runName}`,
      `project: ${project.project}`,
      `env: ${context.env} (tier ${context.tier})`,
      `accounts: ${states.map((state) => state.account).join(', ')}`,
      `command: ${commandLine}`,
      `exitCode: ${result.code}`,
      '',
      '## stdout',
      result.stdout.trimEnd(),
      '',
      '## stderr',
      result.stderr.trimEnd(),
      '',
    ].join('\n'),
    'utf8',
  )

  const reportJsonPath = join(e2eOutputDir, 'report.json')
  let reportRaw: string | null = null
  let parsed: ParsedRun | null = null
  if (await fileExists(reportJsonPath)) {
    try {
      reportRaw = await readFile(reportJsonPath, 'utf8')
      parsed = parseReportDocument(reportRaw, join(e2eOutputDir, 'results'))
    } catch {
      reportRaw = null
      parsed = null
    }
  }
  parsed ??= parseStandardOutput(`${result.stdout}\n${result.stderr}`)

  if (parsed?.selected === 0) {
    throw new AttestError(
      'NO_TESTS',
      `no tests were selected in ${projectDir}; check testDir "${project.testDir}"${options.test ? ` and the --test pattern "${options.test}"` : ''}`,
    )
  }

  const screenshots = await collectRunScreenshots({
    projectDir,
    e2eResultsDir: join(e2eOutputDir, 'results'),
    reportRaw,
  })
  const evidenceBySource = new Map(
    screenshots.files.map((entry) => [entry.sourcePath, entry.path]),
  )

  // Every archived screenshot is opened and verified before it is presented as
  // evidence: a placeholder or half-rendered image must not read as a pass.
  const inspections = new Map<string, ScreenshotInspection>()
  for (const file of screenshots.files) {
    inspections.set(file.path, await inspectScreenshot(file.path))
  }
  const caseIndex = await loadCaseIndex(join(projectDir, project.caseDir))
  const evidenceCards = buildEvidenceCards({
    screenshots: screenshots.files,
    cases: caseIndex,
    run: { env: context.env, project: project.project },
    inspections,
    ...(context.branch ? { envBranch: context.branch } : {}),
  })

  // Compose one self-contained evidence image per card, beside its screenshot,
  // so the case id / branch / expected result travel with the picture itself.
  for (const card of evidenceCards) {
    const inspection = inspections.get(card.imagePath)
    if (inspection?.ok !== true) continue
    try {
      const png = await readFile(card.imagePath)
      const svg = buildEvidenceImageSvg(card, { pngBase64: png.toString('base64') })
      const target = card.imagePath.replace(/\.png$/i, '') + '.evidence.svg'
      await writeFile(target, svg, 'utf8')
      card.evidenceImagePath = target
      card.evidenceImageSrc = pathToFileSrc(target)
    } catch {
      // A composed image is an extra; the report still works without it.
    }
  }

  const passed = parsed?.passed ?? 0
  let failed = parsed?.failed ?? 0
  let failures = (parsed?.failures ?? []).map((failure) => {
    const evidence = failure.screenshot ? evidenceBySource.get(failure.screenshot) : undefined
    return evidence ? { ...failure, evidenceScreenshot: evidence } : failure
  })

  if (failures.length > 0 && failed === 0) failed = failures.length

  if (failures.length === 0 && (failed > 0 || result.code !== 0)) {
    if (failed === 0) failed = 1
    const detail =
      result.stderr.trim() || result.stdout.trim() || `e2e exited with code ${result.code}`
    failures = [
      {
        title: failed > 1 ? `${failed} tests failed` : 'e2e run failed',
        error: detail,
      },
    ]
  }

  const ok = result.code === 0 && failed === 0 && failures.length === 0
  const code = ok ? 'TESTS_COMPLETED' : 'TESTS_FAILED'

  const summary: RunSummary = {
    ok,
    code,
    project: project.project,
    env: context.env,
    report: '',
    summary: '',
    log: logPath,
    passed,
    failed,
    failures,
    screenshots,
  }

  const meta = {
    tool: 'attest',
    project: project.project,
    env: context.env,
    tier: context.tier,
    accounts: states.map((state) => state.account),
    baseUrl: context.baseUrl,
    proxy: context.proxy,
    envCookies: context.extraCookies.map((cookie) => cookie.name),
    browser: context.browser.mode === 'attach' ? `attach:${context.browser.endpoint}` : 'launch',
    browserName: context.browser.name ?? null,
    test: options.test ?? null,
    headed: options.headed === true,
    command: commandLine,
    exitCode: result.code,
    passed,
    failed,
    log: logPath,
    startedAt,
    finishedAt: new Date().toISOString(),
    e2eReport: reportRaw !== null ? posix.join(e2eOutputArg, 'report.json') : null,
    aiTrace: options.aiTrace ? posix.join(e2eOutputArg, 'ai-trace.json') : null,
    screenshotsResults: screenshots.resultsDir,
    screenshotsTmp: screenshots.tmpDir,
    screenshotsCount: screenshots.files.length,
  }

  // Emit the per-case review sheet up front: green assertions cannot prove the
  // picture matches the expectation, so the run hands back a checklist whose
  // every row is still `待核对` until someone actually looks at the image.
  const reviewSheetPath = join(runDir, 'review.md')
  await writeFile(
    reviewSheetPath,
    buildReviewSheet(evidenceCards, {
      runId: runName,
      env: context.env,
      project: project.project,
      ...(context.branch ? { branch: context.branch } : {}),
    }),
    'utf8',
  )

  const created = await createReport({ runDir, summary, meta, evidenceCards })
  return { ...summary, report: created.report, summary: created.summary }
}

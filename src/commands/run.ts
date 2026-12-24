import { loadProject } from '../config'
import { fileExists } from '../core/fs'
import { openPath } from '../core/open'
import { fail, ok, toResult } from '../core/result'
import {
  assertProdConfirmed,
  resolveContext,
  type RunContext,
} from '../env/resolve'
import { checkHealth } from '../health/check'
import { ensureWorkspaceRuntime, findToolRoot } from '../runtime/project-runtime'
import { runTesterArmy } from '../runner/run'
import { isStateExpired, readState, statePath as statePathFor } from '../state/store'
import type { AttestResult, EnvState, ProjectConfig } from '../types'
import {
  ensureWorkspaceGitignore,
  projectDir,
  resolveWorkspace,
} from '../workspace'
import { runLogin } from './login'

export interface RunOptions {
  workspace?: string
  project: string
  env?: string
  /** One or more account names; defaults to `default`. */
  account?: string[]
  headed?: boolean
  json?: boolean
  open?: boolean
  login?: boolean
  /** Required when the environment's tier is "prod". */
  confirmProd?: boolean
  /** Attach to a running browser instead of launching one. */
  cdp?: string
  /** Named browser from project.json's `browsers`. */
  browser?: string
  test?: string
  // TesterArmy run options, passed straight through.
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

function loginCommand(
  project: string,
  env: string,
  account: string,
  workspace?: string,
): string {
  const parts = ['attest login', '--project', project, '--env', env]
  if (account !== 'default') parts.push('--account', account)
  if (workspace) parts.push('--workspace', workspace)
  return parts.join(' ')
}

interface StateCheck {
  ok: boolean
  state?: EnvState
  message: string
}

/**
 * Answers "can this run use the saved login state?" without prompting. Missing,
 * expired, or state captured for another URL/proxy all need a fresh login;
 * a malformed state file is a config error and is left to throw.
 */
async function inspectState(
  stateFile: string,
  project: string,
  context: RunContext,
  account: string,
): Promise<StateCheck> {
  if (!(await fileExists(stateFile))) {
    return {
      ok: false,
      message: `no login state for ${project}/${context.env} as "${account}"; run attest login first`,
    }
  }

  const state = await readState(stateFile)
  if (state.project !== project || state.env !== context.env || state.account !== account) {
    return {
      ok: false,
      message: `login state belongs to ${state.project}/${state.env} as "${state.account}", not ${project}/${context.env} as "${account}"`,
    }
  }
  if (state.fingerprint !== context.fingerprint) {
    return {
      ok: false,
      message: `login state for "${account}" was captured for a different URL or proxy (baseUrl ${state.baseUrl}, proxy ${state.proxy ?? 'direct'}); run attest login again`,
    }
  }
  if (isStateExpired(state)) {
    return {
      ok: false,
      message: `login state for ${project}/${context.env} as "${account}" has expired; run attest login again`,
    }
  }
  return { ok: true, state, message: '' }
}

interface ResolvedState {
  account: string
  statePath: string
}

/**
 * Verifies every account the run needs, logging in first when allowed. A run
 * with several accounts is only useful if all of them are usable, so the first
 * problem names the exact account and command that fixes it.
 */
async function resolveStates(
  options: RunOptions,
  project: ProjectConfig,
  context: RunContext,
  workspaceDir: string,
): Promise<AttestResult<ResolvedState[]>> {
  const resolved: ResolvedState[] = []

  for (const account of context.accounts) {
    const stateFile = statePathFor(workspaceDir, project.project, context.env, account)
    const action = {
      type: 'login',
      command: loginCommand(project.project, context.env, account, options.workspace),
    }

    let checked = await inspectState(stateFile, project.project, context, account)
    if (!checked.ok) {
      if (options.login !== true) {
        return fail('LOGIN_REQUIRED', checked.message, action)
      }

      // Borrowing a running browser's session is only meaningful for one
      // account: that browser holds whoever logged into it. With several
      // accounts the second one would silently receive the first one's
      // session, so each account opens its own window instead.
      const mayBorrow = context.accounts.length === 1
      const loginResult = await runLogin({
        workspace: options.workspace,
        project: project.project,
        env: context.env,
        account,
        // `--cdp` is an explicit one-off borrow; honour it for a single
        // account only, and never inherit an environment's attach binding here.
        cdp: mayBorrow ? options.cdp : undefined,
        browser: mayBorrow ? options.browser : undefined,
        ignoreEnvBrowser: true,
        json: false,
      })
      if (!loginResult.ok) {
        return { ok: false, code: loginResult.code, message: loginResult.message, action: loginResult.action }
      }

      checked = await inspectState(stateFile, project.project, context, account)
      if (!checked.ok) {
        return fail(
          'LOGIN_REQUIRED',
          `login did not produce usable state for "${account}": ${checked.message}`,
          action,
        )
      }
    }

    resolved.push({ account, statePath: stateFile })
  }

  return ok(resolved, `${resolved.length} login state(s) ready`)
}

export async function runTestsCommand(options: RunOptions): Promise<AttestResult<unknown>> {
  try {
    const workspaceDir = resolveWorkspace(options.workspace)
    await ensureWorkspaceGitignore(workspaceDir)
    const project = await loadProject(workspaceDir, options.project)

    const context = resolveContext({
      project,
      env: options.env,
      accounts: options.account,
      browser: options.browser,
      cdpEndpoint: options.cdp,
    })
    // Before anything touches the network: a production run must be asked for.
    assertProdConfirmed(context, options.confirmProd === true)

    // Repair the shared dependency tree a fresh checkout of the workspace lost.
    await ensureWorkspaceRuntime(workspaceDir, findToolRoot())

    // Probe only when the environment declares a health check. A production
    // run has already been confirmed above, and probing it adds traffic.
    const entry = project.envs[context.env]
    if (entry.health !== undefined) {
      const health = await checkHealth(entry)
      if (!health.ok) {
        return fail(
          health.code === 'PROXY_UNAVAILABLE' ? 'PROXY_UNAVAILABLE' : 'ENV_MISMATCH',
          health.message ?? 'health check failed',
        )
      }
    }

    const states = await resolveStates(options, project, context, workspaceDir)
    if (!states.ok) {
      return { ok: false, code: states.code, message: states.message, action: states.action }
    }
    const resolvedStates = states.data ?? []

    const summary = await runTesterArmy({
      projectDir: projectDir(workspaceDir, project.project),
      workspaceDir,
      project,
      context,
      states: resolvedStates,
      headed: options.headed,
      test: options.test,
      grep: options.grep,
      tag: options.tag,
      excludeTag: options.excludeTag,
      lastFailed: options.lastFailed,
      changedSince: options.changedSince,
      shard: options.shard,
      workers: options.workers,
      retries: options.retries,
      agent: options.agent,
      maxFailures: options.maxFailures,
      repeatEach: options.repeatEach,
      noCache: options.noCache,
      strictCache: options.strictCache,
      aiTrace: options.aiTrace,
      debug: options.debug,
      actionTimeout: options.actionTimeout,
      assertionTimeout: options.assertionTimeout,
      trace: options.trace,
      video: options.video,
    })

    if (options.open === true && summary.report !== '') {
      openPath(summary.report)
    }

    if (!summary.ok) {
      return {
        ok: false,
        code: 'TESTS_FAILED',
        message: `${summary.failed} of ${summary.passed + summary.failed} tests failed. Report: ${summary.report}`,
        data: summary,
      }
    }

    return ok(
      summary,
      `${summary.passed} tests passed. Report: ${summary.report}`,
      'TESTS_COMPLETED',
    )
  } catch (error) {
    return toResult(error)
  }
}

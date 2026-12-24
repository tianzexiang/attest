import { loadProject } from '../config'
import { loginToEnv } from '../browser/login'
import { assertProdConfirmed, resolveContext } from '../env/resolve'
import { AttestError, fail, ok, toResult } from '../core/result'
import { statePath } from '../state/store'
import type { AttestResult } from '../types'
import { resolveWorkspace } from '../workspace'

export interface LoginOptions {
  workspace?: string
  project: string
  env?: string
  account?: string
  /** Borrow the login from a browser that is already running. */
  cdp?: string
  /** Named browser from project.json's `browsers`. */
  browser?: string
  /**
   * Ignore the environment's own browser binding. A caller that captures
   * several accounts sets this so each account opens its own window instead of
   * every one of them borrowing the same running session.
   */
  ignoreEnvBrowser?: boolean
  /**
   * Required to open a production-tier environment. Logging in there visits
   * the real site, so it gets the same gate a run does.
   */
  confirmProd?: boolean
  headed?: boolean
  json?: boolean
  /** Test/runtime hook that replaces the interactive wait. */
  waitForLogin?: () => Promise<void>
}

export async function runLogin(options: LoginOptions): Promise<AttestResult<unknown>> {
  const account = options.account ?? 'default'
  let envName = options.env ?? ''
  try {
    const workspaceDir = resolveWorkspace(options.workspace)
    const project = await loadProject(workspaceDir, options.project)
    const context = resolveContext({
      project,
      env: options.env,
      accounts: [account],
      browser: options.browser,
      cdpEndpoint: options.cdp,
    })
    envName = context.env
    // Logging in against production opens the real site, so it needs the same
    // confirmation a run does.
    assertProdConfirmed(context, options.confirmProd === true, 'login')
    const path = statePath(workspaceDir, project.project, context.env, account)

    // An attach browser is the one a human already logged into, so borrowing
    // its session is the whole point: read it instead of opening a window.
    // `ignoreEnvBrowser` turns that off for a multi-account capture.
    const entry = options.ignoreEnvBrowser === true
      ? { ...project.envs[context.env], browser: undefined }
      : project.envs[context.env]
    const borrowTarget = options.ignoreEnvBrowser === true
      ? resolveContext({
          project,
          env: context.env,
          accounts: [account],
          browser: options.browser,
          cdpEndpoint: options.cdp,
        })
      : context
    const cdpEndpoint =
      options.cdp !== undefined && options.cdp.trim() !== ''
        ? options.cdp
        : borrowTarget.browser.mode === 'attach'
          ? borrowTarget.browser.endpoint
          : undefined

    const state = await loginToEnv({
      project,
      env: context.env,
      entry,
      account,
      statePath: path,
      headed: options.headed ?? true,
      cdpEndpoint,
      waitForLogin: options.waitForLogin,
    })

    return ok(
      {
        project: state.project,
        env: state.env,
        tier: context.tier,
        account: state.account,
        browser: context.browser.mode === 'attach' ? `attach:${context.browser.endpoint}` : 'launch',
        statePath: path,
        fingerprint: state.fingerprint,
        capturedAt: state.capturedAt,
        origins: state.origins.map((origin) => origin.origin),
        cookieCount: state.cookies.length,
      },
      `login state captured for ${state.project}/${state.env} (${account})`,
    )
  } catch (error) {
    if (error instanceof AttestError) {
      return toResult(error)
    }
    const message = error instanceof Error ? error.message : String(error)
    return fail('LOGIN_REQUIRED', `login failed: ${message}`, {
      type: 'login',
      command: `attest login --project ${options.project}${envName === '' ? '' : ` --env ${envName}`} --account ${account}`,
    })
  }
}

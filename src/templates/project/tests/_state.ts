// @ts-nocheck -- template: typechecked inside a generated project, where `attest` is installed.
import { readFile } from 'node:fs/promises'
import type { EnvState, TesterArmyBrowserLike } from 'attest'
import { applyStateToTesterArmyBrowser, resolveScreenshotPath } from 'attest'

/** Account name → snapshot path, from the run. Falls back to the single account. */
function stateFileFor(account?: string): string | undefined {
  const map = process.env.ATTEST_STATES
  if (map !== undefined && map !== '') {
    const paths = JSON.parse(map) as Record<string, string>
    const names = Object.keys(paths)
    const wanted = account ?? names[0]
    return wanted === undefined ? undefined : paths[wanted]
  }
  return process.env.ATTEST_STATE || undefined
}

/**
 * Restores the login state `attest login` captured, for one account.
 *
 * The runner points ATTEST_STATES at `state/<env>/<account>.json` for every
 * account the run needs. With no account named the first one is used, so a
 * single-account test keeps calling `applyAttestState(browser)` unchanged.
 * Cookies are cleared first: switching accounts mid-suite must not leave the
 * previous account's session in place.
 */
export async function applyAttestState(
  browser: TesterArmyBrowserLike,
  account?: string,
): Promise<void> {
  const statePath = stateFileFor(account)
  if (statePath === undefined || statePath === '') {
    return
  }
  const state = JSON.parse(await readFile(statePath, 'utf8')) as EnvState
  if (typeof browser.clearCookies === 'function') {
    await browser.clearCookies()
  }
  // Environment-level cookies (grayscale switches) are applied before the
  // snapshot, so a cookie the login captured keeps its value.
  const envCookies = process.env.ATTEST_ENV_COOKIES
  if (envCookies !== undefined && envCookies !== '') {
    await browser.setCookies(JSON.parse(envCookies))
  }
  await applyStateToTesterArmyBrowser(browser, state)
}

/** Account names this run captured, in the order the command listed them. */
export function attestAccounts(): string[] {
  const map = process.env.ATTEST_STATES
  if (map !== undefined && map !== '') {
    return Object.keys(JSON.parse(map) as Record<string, string>)
  }
  return process.env.ATTEST_STATE ? ['default'] : []
}

function projectRootDir(): string {
  return process.env.ATTEST_PROJECT_DIR || process.cwd()
}

/** Temporary debug screenshots live under `screenshots/tmp/` (gitignored). */
export function tmpScreenshotPath(name: string, category?: string): string {
  return resolveScreenshotPath(projectRootDir(), { kind: 'tmp', name, category })
}

/** Categorized result/evidence screenshots live under `screenshots/results/<category>/`. */
export function resultScreenshotPath(category: string, name: string): string {
  return resolveScreenshotPath(projectRootDir(), { kind: 'result', category, name })
}

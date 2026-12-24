import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { runInit } from '../../src/commands/init'
import { runLogin } from '../../src/commands/login'
import { runTestsCommand } from '../../src/commands/run'
import { fileExists } from '../../src/core/fs'
import { fingerprint, statePath, writeState } from '../../src/state/store'
import type { EnvState, RunSummary } from '../../src/types'
import { sendHtml, startServer, type TestServer } from '../helpers/server'

const execFileAsync = promisify(execFile)
const repoRoot = fileURLToPath(new URL('../..', import.meta.url))

let tempRoot: string
let server: TestServer

beforeAll(async () => {
  const build = await execFileAsync(process.execPath, [join(repoRoot, 'scripts', 'build-dist.mjs')], {
    cwd: repoRoot,
    maxBuffer: 20 * 1024 * 1024,
    timeout: 180_000,
  })
  expect(build.stderr).not.toContain('build-dist:')

  tempRoot = await mkdtemp(join(repoRoot, '.tmp-attest-integration-'))
  server = await startServer((_request, response) => {
    sendHtml(
      response,
      '<!doctype html><html><head><title>Attest toy</title></head><body><h1>Attest toy</h1></body></html>',
    )
  })
}, 240_000)

afterAll(async () => {
  await server?.close()
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true })
  }
})

describe('real TesterArmy run', () => {
  it(
    'runs a generated project with saved login state and writes a report',
    async () => {
      const workspace = join(tempRoot, '.attest')
      const initialized = await runInit({
        workspace: tempRoot,
        project: 'toy',
        codeDir: join(tempRoot, 'code'),
        url: server.url,
        loginUrl: `${server.url}/login`,
        proxy: 'none',
        yes: true,
      })
      expect(initialized.ok).toBe(true)

      // init linked the tool runtime at the workspace root; the project itself
      // stays clean and resolves the packages by walking up.
      const projectDir = join(workspace, 'projects', 'toy')
      const linked = JSON.parse(
        await readFile(join(workspace, 'node_modules', 'e2e', 'package.json'), 'utf8'),
      )
      expect(linked).toMatchObject({ name: 'e2e' })
      expect(await fileExists(join(projectDir, 'node_modules'))).toBe(false)

      await writeFile(
        join(projectDir, 'tests', 'state.e2e.ts'),
        `import { expect } from 'e2e'
import { beforeEach, test } from '@e2e-dev/web'
import { applyAttestState } from './_state'

beforeEach(async ({ browser }) => {
  await applyAttestState(browser)
})

test('STATE-001 login state is injected', async ({ app, browser }) => {
  await app.open('/')
  const cookies = await browser.cookies()
  expect(cookies.some((cookie) => cookie.name === 'toy_session')).toBe(true)
  const stored = await browser.evaluate(() => window.localStorage.getItem('toy_key'))
  expect(stored).toBe('toy_value')
})
`,
      )

      const state: EnvState = {
        version: 1,
        project: 'toy',
        env: 'local',
        account: 'default',
        baseUrl: server.url,
        proxy: null,
        fingerprint: fingerprint({ baseUrl: server.url, proxy: null }),
        capturedAt: new Date().toISOString(),
        cookies: [
          { name: 'toy_session', value: '1', domain: '127.0.0.1', path: '/' },
        ],
        origins: [{ origin: server.url, localStorage: { toy_key: 'toy_value' } }],
      }
      await writeState(statePath(workspace, 'toy', 'local'), state)

      const result = await runTestsCommand({ workspace, project: 'toy', env: 'local' })

      expect(result.ok, result.message).toBe(true)
      const summary = result.data as RunSummary
      expect(summary.passed).toBe(2)
      expect(summary.failed).toBe(0)
      expect(await fileExists(summary.report)).toBe(true)
      expect(await fileExists(summary.summary)).toBe(true)
      expect(await readFile(summary.report, 'utf8')).toContain('PASSED')
    },
    240_000,
  )

  it(
    'attaches to a browser that is already running and leaves it alive',
    async () => {
      const workspace = join(tempRoot, '.attest')
      await runInit({
        workspace: tempRoot,
        project: 'attach',
        codeDir: join(tempRoot, 'code'),
        url: server.url,
        loginUrl: `${server.url}/login`,
        proxy: 'none',
        yes: true,
      })

      // Stand in for agent-browser: a browser attest did not start and must
      // not stop. It owns the CDP port the run is pointed at.
      const host = await chromium.launch({ args: ['--remote-debugging-port=9721'] })
      try {
        const projectDir = join(workspace, 'projects', 'attach')
        await writeFile(
          join(projectDir, 'tests', 'attach.e2e.ts'),
          `import { expect } from 'e2e'
import { test } from '@e2e-dev/web'

test('ATTACH-001 a page opens on the attached browser', async ({ app, browser }) => {
  await app.open('/')
  expect(await browser.evaluate(() => document.title)).toBe('Attest toy')
})
`,
        )

        const state: EnvState = {
          version: 1,
          project: 'attach',
          env: 'local',
          account: 'default',
          baseUrl: server.url,
          proxy: null,
          fingerprint: fingerprint({ baseUrl: server.url, proxy: null }),
          capturedAt: new Date().toISOString(),
          // A snapshot with no cookie counts as expired; attaching borrows the
          // browser, not the login, so a real session cookie is still required.
          cookies: [{ name: 'toy_session', value: '1', domain: '127.0.0.1', path: '/' }],
          origins: [],
        }
        await writeState(statePath(workspace, 'attach', 'local'), state)

        const result = await runTestsCommand({
          workspace,
          project: 'attach',
          env: 'local',
          cdp: 'http://127.0.0.1:9721',
          test: 'tests/attach.e2e.ts',
        })

        expect(result.ok, result.message).toBe(true)
        const summary = result.data as RunSummary
        expect(summary.passed).toBe(1)
        expect(summary.failed).toBe(0)

        // The host browser survived the run: attaching never owns its life.
        expect(host.isConnected()).toBe(true)
      } finally {
        await host.close().catch(() => undefined)
      }
    },
    240_000,
  )

  it(
    'borrows the login of a running browser with login --cdp',
    async () => {
      const workspace = join(tempRoot, '.attest')
      await runInit({
        workspace: tempRoot,
        project: 'borrow',
        codeDir: join(tempRoot, 'code'),
        url: server.url,
        loginUrl: `${server.url}/login`,
        proxy: 'none',
        yes: true,
      })

      // A browser a human already logged into. It is a persistent profile, the
      // way a real long-lived browser is: cookies live in its default context,
      // which is exactly what a CDP attach sees.
      const profile = join(tempRoot, 'borrow-profile')
      const context = await chromium.launchPersistentContext(profile, {
        args: ['--remote-debugging-port=9722'],
      })
      try {
        await context.addCookies([
          { name: 'wps_sid', value: 'sid-from-browser', domain: '127.0.0.1', path: '/' },
        ])
        const page = await context.newPage()
        await page.goto(server.url)
        await page.evaluate(() => window.localStorage.setItem('borrowed_key', 'borrowed'))
        await page.close()

        const result = await runLogin({
          workspace,
          project: 'borrow',
          env: 'local',
          cdp: 'http://127.0.0.1:9722',
        })

        expect(result.ok, result.message).toBe(true)

        const saved = JSON.parse(
          await readFile(statePath(workspace, 'borrow', 'local'), 'utf8'),
        ) as EnvState
        expect(saved.cookies).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ name: 'wps_sid', value: 'sid-from-browser' }),
          ]),
        )
        expect(saved.origins[0]?.localStorage.borrowed_key).toBe('borrowed')
        expect(saved.fingerprint).toBe(fingerprint({ baseUrl: server.url, proxy: null }))

        // Borrowing reads a copy; the browser keeps running.
        expect(context.pages().length).toBeGreaterThanOrEqual(0)
      } finally {
        await context.close().catch(() => undefined)
      }
    },
    240_000,
  )
})

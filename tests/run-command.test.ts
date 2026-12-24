import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openPath } from '../src/core/open'
import { fileExists } from '../src/core/fs'
import { AttestError, exitCodeFor, ok } from '../src/core/result'
import { runTestsCommand } from '../src/commands/run'
import { runLogin } from '../src/commands/login'
import { envFingerprint, resolveContext, type RunContext } from '../src/env/resolve'
import { writeTesterArmyConfig } from '../src/runner/config'
import { runTesterArmy } from '../src/runner/run'
import type { EnvState, ProjectConfig, RunSummary } from '../src/types'
import { loadProject } from '../src/config'
import { checkHealth } from '../src/health/check'
import { fingerprint, isStateExpired, readState, statePath } from '../src/state/store'
import { projectDir, resolveWorkspace } from '../src/workspace'
import { installFakeE2E } from './helpers/fake-e2e'
import { withTempDir } from './helpers/temp'
import { defaultProject } from './helpers/workspace'

vi.mock('../src/core/open', () => ({
  openPath: vi.fn(),
}))

vi.mock('../src/commands/login', () => ({
  runLogin: vi.fn(),
}))

vi.mock('../src/runtime/project-runtime', () => ({
  ensureWorkspaceRuntime: vi.fn(),
  findToolRoot: vi.fn(() => '/fake-tool-root'),
}))

vi.mock('../src/workspace', () => ({
  WORKSPACE_DIR_NAME: '.attest',
  WORKSPACE_FILE_NAME: 'workspace.json',
  findWorkspace: vi.fn(),
  resolveWorkspace: vi.fn(),
  ensureWorkspaceGitignore: vi.fn(),
  loadWorkspace: vi.fn(),
  createWorkspace: vi.fn(),
  projectDir: vi.fn(),
}))

vi.mock('../src/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/config')>()),
  projectConfigPath: vi.fn(),
  loadProject: vi.fn(),
  saveProject: vi.fn(),
  validateProject: vi.fn(),
}))

vi.mock('../src/health/check', () => ({
  checkHealth: vi.fn(),
}))

vi.mock('../src/state/store', () => ({
  statePath: vi.fn(),
  readState: vi.fn(),
  writeState: vi.fn(),
  isStateExpired: vi.fn(),
  fingerprint: vi.fn(),
}))

interface FakeE2EOptions {
  passed?: number
  failed?: number
  exitCode?: number
  stdout?: string
}

async function makeFakeProject(
  root: string,
  fake: FakeE2EOptions = {},
): Promise<{ projectPath: string; binDir: string }> {
  const projectPath = join(root, 'project')
  await mkdir(join(projectPath, 'node_modules', 'e2e'), { recursive: true })
  await mkdir(join(projectPath, 'tests'), { recursive: true })
  await writeFile(join(projectPath, 'package.json'), '{"name":"demo","type":"module"}\n')
  const install = await installFakeE2E({ dir: join(root, 'bin'), ...fake })
  vi.stubEnv('PATH', install.pathEnv)
  return { projectPath, binDir: install.binDir }
}

async function installScript(
  root: string,
  script: string,
): Promise<{ projectPath: string; binDir: string }> {
  const projectPath = join(root, 'project')
  await mkdir(join(projectPath, 'node_modules', 'e2e'), { recursive: true })
  await writeFile(join(projectPath, 'package.json'), '{"name":"demo","type":"module"}\n')
  const install = await installFakeE2E({ dir: join(root, 'bin') })
  await writeFile(join(install.binDir, 'e2e.mjs'), script, 'utf8')
  vi.stubEnv('PATH', install.pathEnv)
  return { projectPath, binDir: install.binDir }
}

function validState(account = 'default'): EnvState {
  return {
    version: 1,
    project: 'kdocs',
    env: 'test',
    account,
    baseUrl: 'https://www.kdocs.cn/l/test',
    proxy: 'http://127.0.0.1:8899',
    // The real fingerprint for the default test environment, so the state
    // passes the same check a captured snapshot would.
    fingerprint: envFingerprint({
      baseUrl: 'https://www.kdocs.cn/l/test',
      proxy: 'http://127.0.0.1:8899',
    }),
    capturedAt: new Date().toISOString(),
    cookies: [],
    origins: [],
  }
}

/** The run context the command builds for the default test environment. */
function testContext(overrides: Partial<RunContext> = {}): RunContext {
  return { ...resolveContext({ project: defaultProject(), env: 'test' }), ...overrides }
}

function primeWorkspace(
  projectPath: string,
  stateFile: string,
  project: ProjectConfig = defaultProject(),
): void {
  vi.mocked(resolveWorkspace).mockReturnValue(join(dirname(projectPath), '.attest'))
  vi.mocked(projectDir).mockReturnValue(projectPath)
  vi.mocked(loadProject).mockResolvedValue(project)
  vi.mocked(statePath).mockReturnValue(stateFile)
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(fingerprint).mockReturnValue('fingerprint')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('writeTesterArmyConfig', () => {
  it('writes e2e.config.ts wired to the proxy provider and the run base url', async () => {
    await withTempDir(async (root) => {
      const path = await writeTesterArmyConfig({
        projectDir: root,
        project: defaultProject(),
        context: testContext(),
      })

      expect(path).toBe(join(root, 'e2e.config.ts'))
      const content = await readFile(path, 'utf8')
      expect(content).toContain("from 'attest/testerarmy'")
      expect(content).toContain("from '@e2e-dev/web'")
      expect(content).toContain('createProxyProvider')
      expect(content).toContain('process.env.ATTEST_PROXY_URL')
      expect(content).toContain('process.env.ATTEST_BASE_URL!')
      expect(content).toContain('projectId: "kdocs"')
    })
  })

  it('leaves an existing e2e.config.ts untouched', async () => {
    await withTempDir(async (root) => {
      const path = join(root, 'e2e.config.ts')
      await writeFile(path, '// custom config\n')

      const returned = await writeTesterArmyConfig({
        projectDir: root,
        project: defaultProject(),
        context: testContext(),
      })

      expect(returned).toBe(path)
      expect(await readFile(path, 'utf8')).toBe('// custom config\n')
    })
  })
})

describe('runTesterArmy', () => {
  it('runs e2e in the project and reports a passing run', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await makeFakeProject(root, { passed: 2, failed: 0 })

      const summary = await runTesterArmy({
        projectDir: projectPath,
        project: defaultProject(),
        context: testContext(),
        states: [{ account: 'default', statePath: join(root, 'state.json') }],
      })

      expect(summary.ok).toBe(true)
      expect(summary.code).toBe('TESTS_COMPLETED')
      expect(summary.passed).toBe(2)
      expect(summary.failed).toBe(0)
      expect(summary.failures).toEqual([])
      expect(summary.project).toBe('kdocs')
      expect(summary.env).toBe('test')
      expect(summary.report).toContain('index.html')
      expect(summary.log).toBeDefined()
      expect(await fileExists(summary.log as string)).toBe(true)
      expect(await readFile(summary.log as string, 'utf8')).toContain('fake-e2e')

      const runDir = dirname(summary.report)
      expect(await fileExists(join(runDir, 'index.html'))).toBe(true)
      expect(await fileExists(join(runDir, 'summary.md'))).toBe(true)
      expect(await fileExists(join(runDir, 'meta.json'))).toBe(true)
    })
  })

  it('reports failures parsed from the e2e result JSON', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await makeFakeProject(root, { passed: 1, failed: 2 })

      const summary = await runTesterArmy({
        projectDir: projectPath,
        project: defaultProject(),
        context: testContext(),
        states: [{ account: 'default', statePath: join(root, 'state.json') }],
      })

      expect(summary.ok).toBe(false)
      expect(summary.code).toBe('TESTS_FAILED')
      expect(exitCodeFor(summary.code)).toBe(1)
      expect(summary.passed).toBe(1)
      expect(summary.failed).toBe(2)
      expect(summary.failures).toHaveLength(2)
      expect(summary.failures[0]).toMatchObject({
        caseId: 'CASE-001',
        title: 'fake failure 1',
        error: 'fake error',
      })
    })
  })

  it('treats a non-zero exit without JSON as one failure carrying stderr', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await installScript(
        root,
        "process.stderr.write('boom: config missing\\n')\nprocess.exit(2)\n",
      )

      const summary = await runTesterArmy({
        projectDir: projectPath,
        project: defaultProject(),
        context: testContext(),
        states: [{ account: 'default', statePath: join(root, 'state.json') }],
      })

      expect(summary.ok).toBe(false)
      expect(summary.code).toBe('TESTS_FAILED')
      expect(summary.passed).toBe(0)
      expect(summary.failed).toBe(1)
      expect(summary.failures).toHaveLength(1)
      expect(summary.failures[0]?.error).toContain('boom: config missing')
    })
  })

  it('treats a zero exit without JSON as all tests passed', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await installScript(
        root,
        "process.stdout.write('all good\\n')\nprocess.exit(0)\n",
      )

      const summary = await runTesterArmy({
        projectDir: projectPath,
        project: defaultProject(),
        context: testContext(),
        states: [{ account: 'default', statePath: join(root, 'state.json') }],
      })

      expect(summary.ok).toBe(true)
      expect(summary.code).toBe('TESTS_COMPLETED')
      expect(summary.failed).toBe(0)
    })
  })

  it('parses the report.json written into the e2e output directory', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await installScript(
        root,
        `import { mkdirSync, writeFileSync } from 'node:fs'
const index = process.argv.indexOf('--output')
const output = process.argv[index + 1]
mkdirSync(output, { recursive: true })
writeFileSync(output + '/report.json', JSON.stringify({
  run: {
    status: 'passed',
    summary: { passed: 7, failed: 0 },
    results: [],
    errors: [],
  },
}))
process.stderr.write(JSON.stringify({ passed: 0, failed: 5, failures: [] }) + '\\n')
process.exit(0)
`,
      )

      const summary = await runTesterArmy({
        projectDir: projectPath,
        project: defaultProject(),
        context: testContext(),
        states: [{ account: 'default', statePath: join(root, 'state.json') }],
      })

      expect(summary.ok).toBe(true)
      expect(summary.passed).toBe(7)
      expect(summary.failed).toBe(0)
    })
  })

  it('maps failed results from report.json into failures', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await installScript(
        root,
        `import { mkdirSync, writeFileSync } from 'node:fs'
const index = process.argv.indexOf('--output')
const output = process.argv[index + 1]
mkdirSync(output, { recursive: true })
writeFileSync(output + '/report.json', JSON.stringify({
  run: {
    status: 'failed',
    summary: { passed: 1, failed: 1 },
    results: [
      {
        selected: true,
        status: 'failed',
        titlePath: ['signup', 'creates an account'],
        file: 'tests/signup.e2e.ts',
        attempts: [{ error: { message: 'expected welcome heading' } }],
      },
      { selected: true, status: 'passed', titlePath: ['ok'], file: 'tests/ok.e2e.ts', attempts: [] },
    ],
    errors: [],
  },
}))
process.exit(1)
`,
      )

      const summary = await runTesterArmy({
        projectDir: projectPath,
        project: defaultProject(),
        context: testContext(),
        states: [{ account: 'default', statePath: join(root, 'state.json') }],
      })

      expect(summary.ok).toBe(false)
      expect(summary.code).toBe('TESTS_FAILED')
      expect(summary.failed).toBe(1)
      expect(summary.failures).toHaveLength(1)
      expect(summary.failures[0]).toMatchObject({
        title: 'signup › creates an account',
        error: 'expected welcome heading',
      })
    })
  })

  it('takes the case id from the test title in report.json', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await installScript(
        root,
        `import { mkdirSync, writeFileSync } from 'node:fs'
const index = process.argv.indexOf('--output')
const output = process.argv[index + 1]
mkdirSync(output, { recursive: true })
writeFileSync(output + '/report.json', JSON.stringify({
  run: {
    status: 'failed',
    summary: { passed: 0, failed: 1 },
    results: [
      {
        selected: true,
        status: 'failed',
        titlePath: ['EXAMPLE-001 page opens'],
        file: 'tests/example.e2e.ts',
        attempts: [{ error: { message: 'heading missing' } }],
      },
    ],
    errors: [],
  },
}))
process.exit(1)
`,
      )

      const summary = await runTesterArmy({
        projectDir: projectPath,
        project: defaultProject(),
        context: testContext(),
        states: [{ account: 'default', statePath: join(root, 'state.json') }],
      })

      expect(summary.failures[0]).toMatchObject({
        caseId: 'EXAMPLE-001',
        title: 'EXAMPLE-001 page opens',
        error: 'heading missing',
      })
    })
  })

  it('creates e2e.config.ts when the project has none', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await makeFakeProject(root, { passed: 1, failed: 0 })

      await runTesterArmy({
        projectDir: projectPath,
        project: defaultProject(),
        context: testContext(),
        states: [{ account: 'default', statePath: join(root, 'state.json') }],
      })

      const configPath = join(projectPath, 'e2e.config.ts')
      expect(await fileExists(configPath)).toBe(true)
      expect(await readFile(configPath, 'utf8')).toContain('createProxyProvider')
    })
  })

  it('fails with NO_TESTS when e2e selected no tests', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await installScript(
        root,
        `import { mkdirSync, writeFileSync } from 'node:fs'
const index = process.argv.indexOf('--output')
const output = process.argv[index + 1]
mkdirSync(output, { recursive: true })
writeFileSync(output + '/report.json', JSON.stringify({
  run: {
    status: 'passed',
    summary: { discovered: 0, selected: 0, executed: 0, passed: 0, failed: 0 },
    results: [],
    errors: [],
  },
}))
process.exit(0)
`,
      )

      await expect(
        runTesterArmy({
          projectDir: projectPath,
          project: defaultProject(),
          context: testContext(),
          states: [{ account: 'default', statePath: join(root, 'state.json') }],
        }),
      ).rejects.toMatchObject({
        code: 'NO_TESTS',
        message: expect.stringContaining('no tests'),
      })
    })
  })

  it('maps screenshot and trace paths from report.json artifacts', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await installScript(
        root,
        `import { mkdirSync, writeFileSync } from 'node:fs'
const index = process.argv.indexOf('--output')
const output = process.argv[index + 1]
const resultDir = output + '/results/example-003-fails-on-purpose-abc123'
mkdirSync(resultDir + '/attempt-1/screenshots', { recursive: true })
writeFileSync(resultDir + '/trace.md', '# trace\\n')
writeFileSync(resultDir + '/attempt-1/screenshots/001-failure.png', 'png')
writeFileSync(output + '/report.json', JSON.stringify({
  run: {
    status: 'failed',
    summary: { selected: 1, passed: 0, failed: 1 },
    results: [
      {
        id: 'abc1230000000000',
        selected: true,
        status: 'failed',
        titlePath: ['EXAMPLE-003 fails on purpose'],
        file: 'tests/example.e2e.ts',
        attempts: [{
          error: { message: 'expected visible' },
          artifacts: [
            { kind: 'log', path: 'example-003-fails-on-purpose-abc123/attempt-1/screen-at-failure.txt' },
            { kind: 'screenshot', path: 'example-003-fails-on-purpose-abc123/attempt-1/screenshots/001-failure.png' },
          ],
        }],
      },
    ],
    errors: [],
  },
}))
process.exit(1)
`,
      )

      const summary = await runTesterArmy({
        projectDir: projectPath,
        project: defaultProject(),
        context: testContext(),
        states: [{ account: 'default', statePath: join(root, 'state.json') }],
      })

      expect(summary.failures[0]?.screenshot).toMatch(
        /e2e[\\/]results[\\/]example-003-fails-on-purpose-abc123[\\/]attempt-1[\\/]screenshots[\\/]001-failure\.png$/,
      )
      expect(summary.failures[0]?.trace).toMatch(
        /e2e[\\/]results[\\/]example-003-fails-on-purpose-abc123[\\/]trace\.md$/,
      )
    })
  })

  it('exports screenshot dirs and collects passed and failed screenshots into screenshots/results', async () => {
    await withTempDir(async (root) => {
      const envRecordPath = join(root, 'shot-env.json')
      const { projectPath } = await installScript(
        root,
        `import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const outIdx = process.argv.indexOf('--output')
const outDir = join(process.cwd(), process.argv[outIdx + 1])
const passShot = join(outDir, 'results', 'tc-001-pass-abc', 'attempt-1', 'screenshots', '001-verified.png')
const failShot = join(outDir, 'results', 'tc-002-fail-def', 'attempt-1', 'screenshots', '001-failure.png')
for (const file of [passShot, failShot]) {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, 'png-bytes')
}
writeFileSync(${JSON.stringify(envRecordPath)}, JSON.stringify({
  ATTEST_PROJECT_DIR: process.env.ATTEST_PROJECT_DIR ?? null,
  ATTEST_SCREENSHOT_TMP_DIR: process.env.ATTEST_SCREENSHOT_TMP_DIR ?? null,
  ATTEST_SCREENSHOT_RESULTS_DIR: process.env.ATTEST_SCREENSHOT_RESULTS_DIR ?? null,
}))
mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, 'report.json'), JSON.stringify({
  run: {
    summary: { selected: 2, passed: 1, failed: 1 },
    results: [
      {
        selected: true,
        status: 'passed',
        titlePath: ['TC-001 renders entry'],
        file: 'tests/entry.e2e.ts',
        attempts: [{
          artifacts: [{ kind: 'screenshot', path: 'tc-001-pass-abc/attempt-1/screenshots/001-verified.png' }],
        }],
      },
      {
        selected: true,
        status: 'failed',
        titlePath: ['TC-002 missing button'],
        file: 'tests/entry.e2e.ts',
        attempts: [{
          error: { message: 'missing' },
          artifacts: [{ kind: 'screenshot', path: 'tc-002-fail-def/attempt-1/screenshots/001-failure.png' }],
        }],
      },
    ],
  },
}))
process.exit(1)
`,
      )

      const summary = await runTesterArmy({
        projectDir: projectPath,
        project: defaultProject(),
        context: testContext(),
        states: [{ account: 'default', statePath: join(root, 'state.json') }],
      })

      const recorded = JSON.parse(await readFile(envRecordPath, 'utf8'))
      expect(recorded).toEqual({
        ATTEST_PROJECT_DIR: projectPath,
        ATTEST_SCREENSHOT_TMP_DIR: join(projectPath, 'screenshots', 'tmp'),
        ATTEST_SCREENSHOT_RESULTS_DIR: join(projectPath, 'screenshots', 'results'),
      })
      expect(existsSync(join(projectPath, 'screenshots', 'tmp'))).toBe(true)
      expect(existsSync(join(projectPath, 'screenshots', 'results'))).toBe(true)
      expect(
        existsSync(join(projectPath, 'screenshots', 'results', 'cases', 'TC-001', '001-verified.png')),
      ).toBe(true)
      expect(
        existsSync(join(projectPath, 'screenshots', 'results', 'failures', 'TC-002', '001-failure.png')),
      ).toBe(true)
      expect(summary.failures[0]?.evidenceScreenshot).toBe(
        join(projectPath, 'screenshots', 'results', 'failures', 'TC-002', '001-failure.png'),
      )
      expect(summary.screenshots?.files).toHaveLength(2)
    })
  })

  it('runs a hoisted e2e package when the project has no local node_modules', async () => {
    await withTempDir(async (root) => {
      const projectPath = join(root, 'packages', 'app')
      await mkdir(join(projectPath, 'tests'), { recursive: true })
      await writeFile(join(projectPath, 'package.json'), '{"name":"app","type":"module"}\n')

      const e2eDir = join(root, 'node_modules', 'e2e')
      await mkdir(join(e2eDir, 'dist', 'cli'), { recursive: true })
      await writeFile(
        join(e2eDir, 'package.json'),
        JSON.stringify({ name: 'e2e', main: 'index.js', bin: { e2e: './dist/cli/bin.js' } }),
      )
      await writeFile(join(e2eDir, 'index.js'), 'export {}\n')
      await writeFile(
        join(e2eDir, 'dist', 'cli', 'bin.js'),
        "process.stdout.write(JSON.stringify({ passed: 4, failed: 0, failures: [] }) + '\\n')\nprocess.exit(0)\n",
      )

      const summary = await runTesterArmy({
        projectDir: projectPath,
        project: defaultProject(),
        context: testContext(),
        states: [{ account: 'default', statePath: join(root, 'state.json') }],
      })

      expect(summary.ok).toBe(true)
      expect(summary.passed).toBe(4)
    })
  })

  it('exports the model block to the e2e environment', async () => {
    await withTempDir(async (root) => {
      const recordPath = join(root, 'record.json')
      const { projectPath } = await installScript(
        root,
        `import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(recordPath)}, JSON.stringify({
  env: {
    ATTEST_MODEL: process.env.ATTEST_MODEL ?? null,
    ATTEST_MODEL_BASE_URL: process.env.ATTEST_MODEL_BASE_URL ?? null,
    ATTEST_MODEL_API_KEY: process.env.ATTEST_MODEL_API_KEY ?? null,
  },
}))
process.stderr.write(JSON.stringify({ passed: 1, failed: 0, failures: [] }) + '\\n')
process.exit(0)
`,
      )

      vi.stubEnv('TEAM_GATEWAY_KEY', 'sk-team-secret')
      const project = {
        ...defaultProject(),
        model: {
          name: 'deepseek-v4.1-flash',
          baseURL: 'https://gateway.wps.cn/v1',
          apiKeyEnv: 'TEAM_GATEWAY_KEY',
        },
      }

      await runTesterArmy({
        projectDir: projectPath,
        project,
        context: testContext(),
        states: [{ account: 'default', statePath: join(root, 'state.json') }],
      })

      const record = JSON.parse(await readFile(recordPath, 'utf8')) as {
        env: Record<string, string | null>
      }
      expect(record.env.ATTEST_MODEL).toBe('deepseek-v4.1-flash')
      expect(record.env.ATTEST_MODEL_BASE_URL).toBe('https://gateway.wps.cn/v1')
      expect(record.env.ATTEST_MODEL_API_KEY).toBe('sk-team-secret')
    })
  })

  it('passes TesterArmy selection, execution, and cache options through', async () => {
    await withTempDir(async (root) => {
      const recordPath = join(root, 'record.json')
      const { projectPath } = await installScript(
        root,
        `import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(recordPath)}, JSON.stringify(process.argv.slice(2)))
process.stderr.write(JSON.stringify({ passed: 1, failed: 0, failures: [] }) + '\\n')
process.exit(0)
`,
      )

      await runTesterArmy({
        projectDir: projectPath,
        project: defaultProject(),
        context: testContext(),
        states: [{ account: 'default', statePath: join(root, 'state.json') }],
        test: 'tests/a.e2e.ts',
        grep: ['checkout', 'refund'],
        tag: ['smoke'],
        excludeTag: ['slow'],
        lastFailed: true,
        changedSince: 'origin/main',
        shard: '1/2',
        workers: '4',
        retries: '2',
        agent: ['ux'],
        maxFailures: '3',
        repeatEach: '2',
        noCache: true,
        strictCache: true,
        aiTrace: true,
        debug: true,
        actionTimeout: '5000',
        assertionTimeout: '3000',
        trace: 'on',
        video: 'retain-on-failure',
      })

      const argv = JSON.parse(await readFile(recordPath, 'utf8')) as string[]
      expect(argv).toContain('tests/a.e2e.ts')
      expect(argv).toEqual(
        expect.arrayContaining([
          '--grep', 'checkout', '--grep', 'refund',
          '--tag', 'smoke',
          '--exclude-tag', 'slow',
          '--last-failed',
          '--changed-since', 'origin/main',
          '--shard', '1/2',
          '--workers', '4',
          '--retries', '2',
          '--agent', 'ux',
          '--max-failures', '3',
          '--repeat-each', '2',
          '--no-cache',
          '--strict-cache',
          '--ai-trace',
          '--debug',
          '--action-timeout', '5000',
          '--assertion-timeout', '3000',
          '--trace', 'on',
          '--video', 'retain-on-failure',
        ]),
      )
    })
  })

  it('passes the run environment to e2e', async () => {
    await withTempDir(async (root) => {
      const recordPath = join(root, 'record.json')
      const { projectPath } = await installScript(
        root,
        `import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(recordPath)}, JSON.stringify({
  argv: process.argv.slice(2),
  env: {
    ATTEST_BASE_URL: process.env.ATTEST_BASE_URL ?? null,
    ATTEST_PROXY_URL: process.env.ATTEST_PROXY_URL ?? null,
    ATTEST_PROXY_PORT: process.env.ATTEST_PROXY_PORT ?? null,
    ATTEST_STATE: process.env.ATTEST_STATE ?? null,
    ATTEST_HEADED: process.env.ATTEST_HEADED ?? null,
    ATTEST_PROJECT: process.env.ATTEST_PROJECT ?? null,
    ATTEST_ENV: process.env.ATTEST_ENV ?? null,
    ATTEST_ACCOUNT: process.env.ATTEST_ACCOUNT ?? null,
    PATH: process.env.PATH ?? null,
  },
}))
process.stderr.write(JSON.stringify({ passed: 1, failed: 0, failures: [] }) + '\\n')
process.exit(0)
`,
      )
      const stateFile = join(root, 'state', 'test', 'default.json')

      await runTesterArmy({
        projectDir: projectPath,
        workspaceDir: root,
        project: defaultProject(),
        context: testContext(),
        states: [{ account: 'default', statePath: stateFile }],
        headed: true,
        test: 'tests/login.e2e.ts',
      })

      const record = JSON.parse(await readFile(recordPath, 'utf8')) as {
        argv: string[]
        env: Record<string, string | null>
      }

      expect(record.argv[0]).toBe('run')
      expect(record.argv).toContain('tests/login.e2e.ts')
      const outputIndex = record.argv.indexOf('--output')
      expect(outputIndex).toBeGreaterThan(-1)
      expect(record.argv[outputIndex + 1]).toMatch(/^reports\/.+\/e2e$/)
      expect(record.env.ATTEST_BASE_URL).toBe('https://www.kdocs.cn/l/test')
      expect(record.env.ATTEST_PROXY_URL).toBe('http://127.0.0.1:8899')
      expect(record.env.ATTEST_PROXY_PORT).toBe('8899')
      expect(record.env.ATTEST_STATE).toBe(stateFile)
      expect(record.env.ATTEST_HEADED).toBe('1')
      expect(record.env.ATTEST_PROJECT).toBe('kdocs')
      expect(record.env.ATTEST_ENV).toBe('test')
      expect(record.env.ATTEST_ACCOUNT).toBe('default')
      // The shared runtime sits at the workspace root, so its bin comes first.
      const pathEntries = (record.env.PATH ?? '').split(delimiter)
      expect(pathEntries[0]).toBe(join(root, 'node_modules', '.bin'))
      expect(pathEntries[1]).toBe(join(projectPath, 'node_modules', '.bin'))
    })
  })

  it('fails with COMMAND_FAILED when the project has no e2e dependency installed', async () => {
    await withTempDir(async (root) => {
      const projectPath = join(root, 'project')
      await mkdir(projectPath, { recursive: true })
      const emptyBin = join(root, 'empty-bin')
      await mkdir(emptyBin, { recursive: true })
      vi.stubEnv('PATH', emptyBin)

      await expect(
        runTesterArmy({
          projectDir: projectPath,
          project: defaultProject(),
          context: testContext(),
          states: [{ account: 'default', statePath: join(root, 'state.json') }],
        }),
      ).rejects.toMatchObject({
        code: 'COMMAND_FAILED',
        message: expect.stringContaining('attest install-skill'),
      })
    })
  })
})

describe('runTestsCommand', () => {
  it('runs e2e and returns the run summary when login state is valid', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await makeFakeProject(root, { passed: 3, failed: 0 })
      const stateFile = join(root, 'state.json')
      await writeFile(stateFile, '{}')
      primeWorkspace(projectPath, stateFile)
      vi.mocked(readState).mockResolvedValue(validState())
      vi.mocked(isStateExpired).mockReturnValue(false)

      const result = await runTestsCommand({ project: 'kdocs', env: 'test' })

      expect(result.ok).toBe(true)
      expect(result.code).toBe('TESTS_COMPLETED')
      expect(exitCodeFor(result.code)).toBe(0)

      const summary = result.data as RunSummary
      expect(summary.passed).toBe(3)
      expect(summary.report).toContain('index.html')
      expect(checkHealth).not.toHaveBeenCalled()
    })
  })

  it('returns TESTS_FAILED when the run has failures', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await makeFakeProject(root, { passed: 1, failed: 2 })
      const stateFile = join(root, 'state.json')
      await writeFile(stateFile, '{}')
      primeWorkspace(projectPath, stateFile)
      vi.mocked(readState).mockResolvedValue(validState())
      vi.mocked(isStateExpired).mockReturnValue(false)

      const result = await runTestsCommand({ project: 'kdocs', env: 'test' })

      expect(result.ok).toBe(false)
      expect(result.code).toBe('TESTS_FAILED')
      expect(exitCodeFor(result.code)).toBe(1)
      expect((result.data as RunSummary).failed).toBe(2)
    })
  })

  it('returns LOGIN_REQUIRED with a login command when no state was captured', async () => {
    await withTempDir(async (root) => {
      const projectPath = join(root, 'project')
      const stateFile = join(root, 'state.json')
      primeWorkspace(projectPath, stateFile)

      const result = await runTestsCommand({ project: 'kdocs', env: 'test' })

      expect(result.ok).toBe(false)
      expect(result.code).toBe('LOGIN_REQUIRED')
      expect(result.action?.command).toBe('attest login --project kdocs --env test')
      expect(readState).not.toHaveBeenCalled()
    })
  })

  it('returns LOGIN_REQUIRED when the state is expired', async () => {
    await withTempDir(async (root) => {
      const projectPath = join(root, 'project')
      const stateFile = join(root, 'state.json')
      await writeFile(stateFile, '{}')
      primeWorkspace(projectPath, stateFile)
      vi.mocked(readState).mockResolvedValue(validState())
      vi.mocked(isStateExpired).mockReturnValue(true)

      const result = await runTestsCommand({ project: 'kdocs', env: 'test' })

      expect(result.ok).toBe(false)
      expect(result.code).toBe('LOGIN_REQUIRED')
      expect(result.action?.command).toContain('attest login')
    })
  })

  it('returns LOGIN_REQUIRED when the state was captured for another URL or proxy', async () => {
    await withTempDir(async (root) => {
      const projectPath = join(root, 'project')
      const stateFile = join(root, 'state.json')
      await writeFile(stateFile, '{}')
      primeWorkspace(projectPath, stateFile)
      // A snapshot captured somewhere else: its fingerprint cannot match the
      // destination the context resolves to.
      vi.mocked(readState).mockResolvedValue({
        ...validState(),
        baseUrl: 'https://staging.example.test',
        proxy: null,
        fingerprint: envFingerprint({ baseUrl: 'https://staging.example.test', proxy: null }),
      })
      vi.mocked(isStateExpired).mockReturnValue(false)

      const result = await runTestsCommand({ project: 'kdocs', env: 'test' })

      expect(result.ok).toBe(false)
      expect(result.code).toBe('LOGIN_REQUIRED')
      expect(result.message).toContain('different URL or proxy')
      expect(result.action?.command).toContain('attest login')
    })
  })

  it('returns LOGIN_REQUIRED when the state belongs to another project or environment', async () => {
    await withTempDir(async (root) => {
      const projectPath = join(root, 'project')
      const stateFile = join(root, 'state.json')
      await writeFile(stateFile, '{}')
      primeWorkspace(projectPath, stateFile)
      vi.mocked(readState).mockResolvedValue({ ...validState(), env: 'prod' })
      vi.mocked(isStateExpired).mockReturnValue(false)

      const result = await runTestsCommand({ project: 'kdocs', env: 'test' })

      expect(result.ok).toBe(false)
      expect(result.code).toBe('LOGIN_REQUIRED')
      expect(result.message).toContain('prod')
      expect(result.action?.command).toContain('attest login')
    })
  })

  it('logs in first when --login is set and the state is missing', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await makeFakeProject(root, { passed: 1, failed: 0 })
      const stateFile = join(root, 'state.json')
      primeWorkspace(projectPath, stateFile)
      vi.mocked(runLogin).mockImplementation(async () => {
        await writeFile(stateFile, '{}')
        return ok({}, 'login state saved')
      })
      vi.mocked(readState).mockResolvedValue(validState())
      vi.mocked(isStateExpired).mockReturnValue(false)

      const result = await runTestsCommand({
        project: 'kdocs',
        env: 'test',
        login: true,
        workspace: join(root, '.attest'),
      })

      expect(result.ok).toBe(true)
      expect(runLogin).toHaveBeenCalledWith({
        workspace: join(root, '.attest'),
        project: 'kdocs',
        env: 'test',
        account: 'default',
        cdp: undefined,
        browser: undefined,
        ignoreEnvBrowser: true,
        json: false,
      })
      expect((result.data as RunSummary).passed).toBe(1)
    })
  })

  it('returns the login failure without running tests when --login cannot complete', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await makeFakeProject(root, { passed: 1, failed: 0 })
      const stateFile = join(root, 'state.json')
      primeWorkspace(projectPath, stateFile)
      vi.mocked(runLogin).mockResolvedValue({
        ok: false,
        code: 'LOGIN_REQUIRED',
        message: 'login timed out',
      })

      const result = await runTestsCommand({ project: 'kdocs', env: 'test', login: true })

      expect(result.ok).toBe(false)
      expect(result.code).toBe('LOGIN_REQUIRED')
      expect(result.message).toContain('login timed out')
    })
  })

  it('opens the report after a completed run when --open is set', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await makeFakeProject(root, { passed: 1, failed: 0 })
      const stateFile = join(root, 'state.json')
      await writeFile(stateFile, '{}')
      primeWorkspace(projectPath, stateFile)
      vi.mocked(readState).mockResolvedValue(validState())
      vi.mocked(isStateExpired).mockReturnValue(false)

      const result = await runTestsCommand({ project: 'kdocs', env: 'test', open: true })

      expect(result.ok).toBe(true)
      expect(openPath).toHaveBeenCalledTimes(1)
      expect(openPath).toHaveBeenCalledWith((result.data as RunSummary).report)
    })
  })

  it('returns the health check failure without touching login state', async () => {
    await withTempDir(async (root) => {
      const projectPath = join(root, 'project')
      const stateFile = join(root, 'state.json')
      const base = defaultProject()
      const project: ProjectConfig = {
        ...base,
        envs: {
          ...base.envs,
          test: { ...base.envs.test, health: { url: 'http://127.0.0.1:8899/health' } },
        },
      }
      primeWorkspace(projectPath, stateFile, project)
      vi.mocked(checkHealth).mockResolvedValue({
        ok: false,
        code: 'PROXY_UNAVAILABLE',
        message: 'proxy unreachable',
      })

      const result = await runTestsCommand({ project: 'kdocs', env: 'test' })

      expect(result.ok).toBe(false)
      expect(result.code).toBe('PROXY_UNAVAILABLE')
      expect(result.message).toContain('proxy unreachable')
      expect(readState).not.toHaveBeenCalled()
    })
  })

  it('returns COMMAND_FAILED when the project has no e2e dependency', async () => {
    await withTempDir(async (root) => {
      const projectPath = join(root, 'project')
      const stateFile = join(root, 'state.json')
      await writeFile(stateFile, '{}')
      primeWorkspace(projectPath, stateFile)
      vi.mocked(readState).mockResolvedValue(validState())
      vi.mocked(isStateExpired).mockReturnValue(false)
      const emptyBin = join(root, 'empty-bin')
      await mkdir(emptyBin, { recursive: true })
      vi.stubEnv('PATH', emptyBin)

      const result = await runTestsCommand({ project: 'kdocs', env: 'test' })

      expect(result.ok).toBe(false)
      expect(result.code).toBe('COMMAND_FAILED')
      expect(result.message).toContain('attest install-skill')
      expect(result.action?.command).toContain('attest install-skill')
    })
  })

  it('refuses a production environment without --confirm-prod', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await makeFakeProject(root, { passed: 1, failed: 0 })
      const stateFile = join(root, 'state.json')
      await writeFile(stateFile, '{}')
      primeWorkspace(projectPath, stateFile)

      const result = await runTestsCommand({ project: 'kdocs', env: 'prod' })

      expect(result.ok).toBe(false)
      expect(result.code).toBe('PROD_CONFIRMATION_REQUIRED')
      expect(result.message).toContain('--confirm-prod')
      // Nothing ran: no health probe, no state read, no e2e process.
      expect(checkHealth).not.toHaveBeenCalled()
      expect(readState).not.toHaveBeenCalled()
    })
  })

  it('runs a confirmed production environment', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await makeFakeProject(root, { passed: 1, failed: 0 })
      const stateFile = join(root, 'state.json')
      await writeFile(stateFile, '{}')
      primeWorkspace(projectPath, stateFile)
      vi.mocked(readState).mockResolvedValue({
        ...validState(),
        env: 'prod',
        baseUrl: 'https://www.kdocs.cn/l/prod',
        proxy: null,
        fingerprint: envFingerprint({ baseUrl: 'https://www.kdocs.cn/l/prod', proxy: null }),
      })
      vi.mocked(isStateExpired).mockReturnValue(false)

      const result = await runTestsCommand({
        project: 'kdocs',
        env: 'prod',
        confirmProd: true,
      })

      expect(result.ok).toBe(true)
      expect(result.code).toBe('TESTS_COMPLETED')
    })
  })

  it('requires a snapshot for every account of a multi-account run', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await makeFakeProject(root, { passed: 1, failed: 0 })
      const first = join(root, 'state', 'alice.json')
      const second = join(root, 'state', 'bob.json')
      await mkdir(join(root, 'state'), { recursive: true })
      await writeFile(first, '{}')
      await writeFile(second, '{}')
      primeWorkspace(projectPath, first)
      vi.mocked(statePath).mockImplementation((_workspace, _project, _env, account) =>
        account === 'bob' ? second : first,
      )
      vi.mocked(readState).mockImplementation(async (path) =>
        String(path) === second
          ? { ...validState('bob'), account: 'bob' }
          : { ...validState('alice'), account: 'alice' },
      )
      // Only the second account's snapshot has expired.
      vi.mocked(isStateExpired).mockImplementation(
        (state) => (state as EnvState).account === 'bob',
      )

      const result = await runTestsCommand({
        project: 'kdocs',
        env: 'test',
        account: ['alice', 'bob'],
      })

      expect(result.ok).toBe(false)
      expect(result.code).toBe('LOGIN_REQUIRED')
      expect(result.message).toContain('bob')
      expect(result.action?.command).toContain('--account bob')
    })
  })

  it('passes every account to the runner when all snapshots are valid', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await makeFakeProject(root, { passed: 1, failed: 0 })
      const first = join(root, 'state', 'alice.json')
      const second = join(root, 'state', 'bob.json')
      await mkdir(join(root, 'state'), { recursive: true })
      await writeFile(first, '{}')
      await writeFile(second, '{}')
      primeWorkspace(projectPath, first)
      vi.mocked(statePath).mockImplementation((_workspace, _project, _env, account) =>
        account === 'bob' ? second : first,
      )
      vi.mocked(readState).mockImplementation(async (path) =>
        String(path) === second
          ? { ...validState('bob'), account: 'bob' }
          : { ...validState('alice'), account: 'alice' },
      )
      vi.mocked(isStateExpired).mockReturnValue(false)

      const result = await runTestsCommand({
        project: 'kdocs',
        env: 'test',
        account: ['alice', 'bob'],
      })

      expect(result.ok).toBe(true)
    })
  })

  it('rejects an unknown account before touching any state', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await makeFakeProject(root, { passed: 1, failed: 0 })
      const stateFile = join(root, 'state.json')
      await writeFile(stateFile, '{}')
      const base = defaultProject()
      primeWorkspace(projectPath, stateFile, {
        ...base,
        accounts: { alice: { note: 'owner' } },
      })

      const result = await runTestsCommand({
        project: 'kdocs',
        env: 'test',
        account: ['nobody'],
      })

      expect(result.ok).toBe(false)
      expect(result.code).toBe('INVALID_CONFIG')
      expect(result.message).toContain('nobody')
      expect(readState).not.toHaveBeenCalled()
    })
  })
})

describe('runTestsCommand --cdp plumbing', () => {
  it('passes --cdp through to the runner so it probes that endpoint', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await makeFakeProject(root, { passed: 1, failed: 0 })
      const stateFile = join(root, 'state.json')
      await writeFile(stateFile, '{}')
      primeWorkspace(projectPath, stateFile)
      vi.mocked(readState).mockResolvedValue(validState())
      vi.mocked(isStateExpired).mockReturnValue(false)

      // A port nothing listens on: if --cdp reaches the runner, the run stops
      // here with an actionable error instead of quietly launching a browser.
      const result = await runTestsCommand({
        project: 'kdocs',
        env: 'test',
        cdp: 'http://127.0.0.1:1',
      })

      expect(result.ok).toBe(false)
      expect(result.code).toBe('COMMAND_FAILED')
      expect(result.message).toContain('127.0.0.1:1')
      expect(result.action?.command).toContain('/json/version')
    })
  })
})

describe('multi-account login isolation', () => {
  it('never borrows one browser session for several accounts', async () => {
    await withTempDir(async (root) => {
      const { projectPath } = await makeFakeProject(root, { passed: 1, failed: 0 })
      const first = join(root, 'state', 'alice.json')
      const second = join(root, 'state', 'bob.json')
      // Neither file exists, so the guard sends both accounts to login.
      primeWorkspace(projectPath, first)
      vi.mocked(statePath).mockImplementation((_w, _p, _e, account) =>
        account === 'bob' ? second : first,
      )
      vi.mocked(runLogin).mockResolvedValue(ok({}, 'captured'))

      await runTestsCommand({
        project: 'kdocs',
        env: 'test',
        account: ['alice', 'bob'],
        login: true,
        cdp: 'http://127.0.0.1:9500',
      })

      // A running browser holds one person's session, so a multi-account
      // capture must never borrow it: the next account would inherit the
      // previous one's identity.
      const calls = vi.mocked(runLogin).mock.calls.map(([options]) => options)
      expect(calls.length).toBeGreaterThan(0)
      for (const call of calls) {
        expect(call?.cdp).toBeUndefined()
        expect(call?.browser).toBeUndefined()
        expect(call?.ignoreEnvBrowser).toBe(true)
      }
    })
  })
})

import { Command, CommanderError, Option } from 'commander'
import { runBrowserSet, runBrowserUnbind } from './commands/browser-set'
import { runEnvSet } from './commands/env-set'
import { runEnvs } from './commands/envs'
import { runInit } from './commands/init'
import { runInstallSkill } from './commands/install-skill'
import { runList } from './commands/list'
import { runLogin } from './commands/login'
import { runReport } from './commands/report'
import { runTestsCommand } from './commands/run'
import { runWorkspace } from './commands/workspace'
import { printResult } from './core/json'
import { exitCodeFor, toResult } from './core/result'
import type { AttestResult } from './types'

const VERSION = '0.1.0'

interface InitCommandOptions {
  workspace?: string
  project?: string
  codeDir?: string
  url?: string
  proxy?: string
  loginUrl?: string
  tier?: 'dev' | 'test' | 'prod'
  yes?: boolean
  json?: boolean
}

interface RunCommandOptions {
  workspace?: string
  project: string
  env?: string
  account?: string[]
  headed?: boolean
  json?: boolean
  open?: boolean
  login?: boolean
  confirmProd?: boolean
  cdp?: string
  browser?: string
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
  cache?: boolean
  strictCache?: boolean
  aiTrace?: boolean
  debug?: boolean
  actionTimeout?: string
  assertionTimeout?: string
  trace?: string | boolean
  video?: string | boolean
}

function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value]
}

/** `--account a,b` and repeated `--account a --account b` both work. */
function collectAccounts(value: string, previous: string[] = []): string[] {
  return [...previous, ...value.split(',').map((part) => part.trim()).filter(Boolean)]
}

interface LoginCommandOptions {
  workspace?: string
  project: string
  env?: string
  account?: string
  cdp?: string
  browser?: string
  json?: boolean
}

interface BrowserSetCommandOptions {
  workspace?: string
  project: string
  name: string
  from?: string
  envs?: string
  remove?: boolean
  replace?: boolean
  json?: boolean
}

interface BrowserUnbindCommandOptions {
  workspace?: string
  project: string
  envs: string
  json?: boolean
}

interface EnvSetCommandOptions {
  workspace?: string
  project: string
  env: string
  from: string
  makeDefault?: boolean
  replace?: boolean
  json?: boolean
}

interface EnvsCommandOptions {
  workspace?: string
  project: string
  env?: string
  json?: boolean
}

interface ReportCommandOptions {
  workspace?: string
  project: string
  json?: boolean
  open?: boolean
}

interface InstallSkillCommandOptions {
  project?: boolean
  target?: string
  registry?: string
  skipDeps?: boolean
  skipBrowser?: boolean
  json?: boolean
}

interface CommonOptions {
  workspace?: string
  json?: boolean
}

function withCommonOptions(command: Command): Command {
  return command
    .option(
      '--workspace <dir>',
      'workspace directory (defaults to discovery from the current directory)',
    )
    .option('--json', 'print a machine-readable JSON result')
}

/** Environment names come from project.json, so nothing is fixed here. */
function envOption(): Option {
  return new Option(
    '--env <name>',
    'environment name defined in project.json (defaults to defaultEnv)',
  )
}

/**
 * Entry point for the `attest` binary. Returns the process exit code instead
 * of calling process.exit, so tests and embedders can invoke it directly.
 */
export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  let resultCode = 0
  const wantsJson = argv.includes('--json')

  const program = new Command()
  program
    .name('attest')
    .description(
      'Agent-first E2E runner with environment-aware login state, proxy isolation, and reports.',
    )
    .version(VERSION)
    .exitOverride()

  const emit = (result: AttestResult<unknown>, json?: boolean): void => {
    printResult(result, json === true)
    resultCode = exitCodeFor(result.code)
  }

  const init = withCommonOptions(program.command('init'))
    .description('create a workspace, a project, and its e2e scaffold')
    .option('--project <name>', 'project name (defaults to the code directory basename or kdocs)')
    .option('--code-dir <dir>', 'directory containing the application under test')
    .option('--url <url>', 'test environment base URL')
    .option('--proxy <port|url|none>', 'local/test proxy (default 8899; "none" goes direct)')
    .option('--login-url <url>', 'login page URL (default https://account.wps.cn)')
    .addOption(
      new Option('--tier <tier>', 'safety tier of the seeded environment').choices([
        'dev',
        'test',
        'prod',
      ]),
    )
    .option('--yes', 'accept defaults without prompting')
    .exitOverride()
  init.action(async (options: InitCommandOptions) => {
    emit(
      await runInit({
        workspace: options.workspace,
        project: options.project,
        codeDir: options.codeDir,
        url: options.url,
        proxy: options.proxy,
        loginUrl: options.loginUrl,
        tier: options.tier,
        yes: options.yes,
        json: options.json,
      }),
      options.json,
    )
  })

  const run = withCommonOptions(program.command('run'))
    .description('run the e2e suite for a project and environment')
    .requiredOption('--project <name>', 'project name')
    .addOption(envOption())
    .option(
      '--account <names>',
      'login account(s) to use; repeatable or comma-separated',
      collectAccounts,
      [],
    )
    .option('--confirm-prod', 'required to run an environment whose tier is "prod"')
    .option('--cdp <endpoint>', 'attach to a running browser instead of launching one')
    .option('--browser <name>', 'named browser from project.json browsers')
    .option('--headed', 'run the browser headed')
    .option('--login', 'log in first if the stored state is missing, expired, or for another environment')
    .option('--test <pattern>', 'only run tests matching the pattern')
    .option('--open', 'open the report after the run')
    .option('--grep <pattern>', 'only tests whose title matches; repeatable', collect, [])
    .option('--tag <tag>', 'only tests carrying this tag; repeatable', collect, [])
    .option('--exclude-tag <tag>', 'leave out tests carrying this tag; repeatable', collect, [])
    .option('--last-failed', 'only tests the previous run did not pass')
    .option('--changed-since <ref>', 'run the configured test filters on changes since a git ref')
    .option('--shard <index/total>', 'one contiguous slice of the selected tests')
    .option('--agent <name>', 'configured agent(s) to run each test with; repeatable', collect, [])
    .option('--workers <n>', 'parallel workers')
    .option('--retries <n>', 'retries per failing test')
    .option('--max-failures <n>', 'stop the run once this many tests failed')
    .option('--repeat-each <n>', 'run every selected test this many times')
    .option('--action-timeout <ms>', 'budget of every engine operation')
    .option('--assertion-timeout <ms>', 'default expect deadline')
    .option('--no-cache', 'run with the replay cache off')
    .option('--strict-cache', 'fail a step whose cache recording no longer replays')
    .option('--ai-trace', 'record every model call to <output>/ai-trace.json')
    .option('--debug', 'print phase timings and the agent step table')
    .option('--trace [mode]', 'which attempts keep a trace page')
    .option('--video [mode]', 'which attempts record a video')
    .exitOverride()
  run.action(async (options: RunCommandOptions) => {
    emit(
      await runTestsCommand({
        workspace: options.workspace,
        project: options.project,
        env: options.env,
        account: options.account,
        confirmProd: options.confirmProd,
        cdp: options.cdp,
        browser: options.browser,
        headed: options.headed,
        json: options.json,
        open: options.open,
        login: options.login,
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
        noCache: options.cache === false,
        strictCache: options.strictCache,
        aiTrace: options.aiTrace,
        debug: options.debug,
        actionTimeout: options.actionTimeout,
        assertionTimeout: options.assertionTimeout,
        trace: options.trace,
        video: options.video,
      }),
      options.json,
    )
  })

  const login = withCommonOptions(program.command('login'))
    .description('capture login state for a project and environment')
    .requiredOption('--project <name>', 'project name')
    .addOption(envOption())
    .option('--account <name>', 'login account to capture')
    .option('--cdp <endpoint>', 'borrow the login from a running browser through CDP')
    .option('--browser <name>', 'named browser from project.json browsers (attach borrows its login)')
    .option('--confirm-prod', 'required to log in to an environment whose tier is prod')
    .exitOverride()
  login.action(async (options: LoginCommandOptions) => {
    emit(
      await runLogin({
        workspace: options.workspace,
        project: options.project,
        env: options.env,
        account: options.account,
        cdp: options.cdp,
        browser: options.browser,
        json: options.json,
      }),
      options.json,
    )
  })

  const envs = withCommonOptions(program.command('envs'))
    .description('list the environments a project defines, with their setup notes')
    .requiredOption('--project <name>', 'project name')
    .option('--env <name>', 'show only this environment')
    .exitOverride()
  envs.action(async (options: EnvsCommandOptions) => {
    emit(
      await runEnvs({
        workspace: options.workspace,
        project: options.project,
        env: options.env,
        json: options.json,
      }),
      options.json,
    )
  })

  const envSet = withCommonOptions(program.command('env-set'))
    .description('write one environment into project.json after validating it')
    .requiredOption('--project <name>', 'project name')
    .requiredOption('--env <name>', 'environment name to create or replace')
    .requiredOption('--from <file>', 'JSON file holding the entry, or - for stdin')
    .option('--make-default', 'make this environment the project defaultEnv')
    .option('--replace', 'rewrite the entry when it already exists')
    .exitOverride()
  envSet.action(async (options: EnvSetCommandOptions) => {
    emit(
      await runEnvSet({
        workspace: options.workspace,
        project: options.project,
        env: options.env,
        from: options.from,
        makeDefault: options.makeDefault,
        replace: options.replace,
        json: options.json,
      }),
      options.json,
    )
  })

  const browserSet = withCommonOptions(program.command('browser-set'))
    .description('record how to reach a browser, so runs can reuse it by name')
    .requiredOption('--project <name>', 'project name')
    .requiredOption('--name <name>', 'browser name')
    .option('--from <file>', 'JSON file holding the entry, or - for stdin')
    .option('--envs <names>', 'bind to environments: one name, comma-separated, or all')
    .option('--remove', 'delete the named browser')
    .option('--replace', 'rewrite the entry when it already exists')
    .exitOverride()
  browserSet.action(async (options: BrowserSetCommandOptions) => {
    emit(
      await runBrowserSet({
        workspace: options.workspace,
        project: options.project,
        name: options.name,
        from: options.from ?? '',
        envs: options.envs,
        remove: options.remove,
        replace: options.replace,
        json: options.json,
      }),
      options.json,
    )
  })

  const browserUnbind = withCommonOptions(program.command('browser-unbind'))
    .description('send environments back to a launched browser')
    .requiredOption('--project <name>', 'project name')
    .requiredOption('--envs <names>', 'one name, comma-separated, or all')
    .exitOverride()
  browserUnbind.action(async (options: BrowserUnbindCommandOptions) => {
    emit(
      await runBrowserUnbind({
        workspace: options.workspace,
        project: options.project,
        envs: options.envs,
        json: options.json,
      }),
      options.json,
    )
  })

  const report = withCommonOptions(program.command('report'))    .description('show the latest run report for a project')
    .requiredOption('--project <name>', 'project name')
    .option('--open', 'open the report')
    .exitOverride()
  report.action(async (options: ReportCommandOptions) => {
    emit(
      await runReport({
        workspace: options.workspace,
        project: options.project,
        json: options.json,
        open: options.open,
      }),
      options.json,
    )
  })

  const installSkill = program
    .command('install-skill')
    .description('install the attest skill bundle into an .agents skills directory')
    .option('--project', 'install into <cwd>/.agents/skills/attest instead of ~/.agents/skills/attest')
    .option('--target <dir>', 'install into an explicit directory')
    .option('--registry <url>', 'npm registry for the tool dependencies')
    .option('--skip-deps', 'do not npm-install the tool dependencies')
    .option('--skip-browser', 'do not check or install the Playwright Chromium browser')
    .option('--json', 'print a machine-readable JSON result')
    .exitOverride()
  installSkill.action(async (options: InstallSkillCommandOptions) => {
    emit(await runInstallSkill(options), options.json)
  })

  const list = withCommonOptions(program.command('list')).description(
    'list the projects in the workspace',
  )
  list.exitOverride()
  list.action(async (options: CommonOptions) => {
    emit(await runList(options), options.json)
  })

  const workspace = withCommonOptions(program.command('workspace')).description(
    'show the resolved workspace and its projects',
  )
  workspace.exitOverride()
  workspace.action(async (options: CommonOptions) => {
    emit(await runWorkspace(options), options.json)
  })

  if (argv.length === 0) {
    program.outputHelp()
    return 0
  }

  try {
    await program.parseAsync(argv, { from: 'user' })
    return resultCode
  } catch (error) {
    if (error instanceof CommanderError) {
      return error.exitCode
    }
    const result = toResult(error)
    printResult(result, wantsJson)
    return exitCodeFor(result.code)
  }
}

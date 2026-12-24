#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { chmod, cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const distDir = join(repoRoot, 'dist')
const REQUIRED_DEPENDENCIES = ['e2e', '@e2e-dev/web', 'playwright', 'commander', 'zod', 'ai', '@ai-sdk/openai-compatible']

const stripShebang = {
  name: 'strip-shebang',
  setup(buildApi) {
    buildApi.onLoad({ filter: /[\\/]src[\\/]bin[\\/]attest\.ts$/ }, async (args) => ({
      contents: (await readFile(args.path, 'utf8')).replace(/^#![^\n]*\r?\n?/, ''),
      loader: 'ts',
      resolveDir: dirname(args.path),
    }))
  },
}

const sharedBuildOptions = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  logLevel: 'warning',
  sourcemap: false,
}

function run(command, args, options = {}) {
  const timeoutMs = options.timeoutMs ?? 120_000
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? repoRoot,
      shell: options.shell ?? false,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`command timed out after ${timeoutMs}ms: ${command} ${args.join(' ')}`))
    }, timeoutMs)

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString()
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString()
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? 1, stdout, stderr })
    })
  })
}

async function requireDirectory(path, label) {
  try {
    const info = await stat(path)
    if (info.isDirectory()) {
      return
    }
  } catch {
    // Fall through to the actionable error below.
  }
  throw new Error(`${label} is missing at ${path}`)
}

async function hasTemplateMarker(dir) {
  try {
    return (await stat(join(dir, 'project', 'cases', 'EXAMPLE.md'))).isFile()
  } catch {
    return false
  }
}

async function resolveTemplateSource() {
  for (const candidate of [join(repoRoot, 'templates'), join(repoRoot, 'src', 'templates')]) {
    if (await hasTemplateMarker(candidate)) {
      return candidate
    }
  }
  throw new Error(
    'project templates are missing; expected templates/project/cases/EXAMPLE.md or src/templates/project/cases/EXAMPLE.md',
  )
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function resetDist() {
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      await rm(distDir, { recursive: true, force: true })
      return
    } catch (error) {
      const code = error instanceof Error ? error.code : undefined
      if (attempt === 5 || (code !== 'EBUSY' && code !== 'EPERM' && code !== 'ENOTEMPTY')) {
        throw error
      }
      await sleep(200 * attempt)
    }
  }
}

async function writePackageJson(rootPackage) {
  if (!rootPackage.dependencies) {
    throw new Error('root package.json has no dependencies')
  }
  for (const name of REQUIRED_DEPENDENCIES) {
    if (!rootPackage.dependencies[name]) {
      throw new Error(`root package.json is missing runtime dependency "${name}"`)
    }
  }

  const packageJson = {
    name: 'attest',
    version: rootPackage.version,
    description: rootPackage.description,
    type: 'module',
    bin: {
      attest: 'bin/attest.mjs',
    },
    exports: {
      '.': './lib/index.mjs',
      './testerarmy': './lib/testerarmy.mjs',
    },
    files: ['bin', 'lib', 'templates', 'skill', 'scripts', 'README.md'],
    engines: rootPackage.engines ?? { node: '>=22' },
    dependencies: Object.fromEntries(
      REQUIRED_DEPENDENCIES.map((name) => [name, rootPackage.dependencies[name]]),
    ),
  }

  await writeFile(
    join(distDir, 'package.json'),
    `${JSON.stringify(packageJson, null, 2)}\n`,
    'utf8',
  )
}

async function writeReadme() {
  const readme = `# attest

Agent-first E2E runner with environment-aware login state, proxy isolation, and reports.

## Install

\`\`\`bash
npm install --save-dev attest
\`\`\`

Requires Node.js 22 or newer. The package is ESM.

## Quick start

\`\`\`bash
npx attest init --project <name> --code-dir ../code \\
  --url https://example.test/app \\
  --login-url https://example.com/login \\
  --proxy http://127.0.0.1:8899 --yes

npx attest run --project <name> --env test --json
npx attest report --project <name> --open
\`\`\`

\`attest run --json\` returns \`data.report\` (the HTML report) and \`data.summary\`
(the Markdown summary). When it returns \`LOGIN_REQUIRED\`, run
\`attest login --project <name> --env <env>\`, finish the login in the opened
browser, then rerun the same command.

## Library

\`\`\`ts
import { loadProject, resolveWorkspace } from 'attest'
import { createProxyProvider } from 'attest/testerarmy'
\`\`\`

## Agent skill

The agent skill ships in \`skill/\`; start at \`skill/SKILL.md\`.
`
  await writeFile(join(distDir, 'README.md'), readme, 'utf8')
}

async function main() {
  const rootPackage = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8'))
  const templateSource = await resolveTemplateSource()
  await requireDirectory(join(repoRoot, 'skill'), 'skill directory')

  await resetDist()
  await mkdir(join(distDir, 'bin'), { recursive: true })
  await mkdir(join(distDir, 'lib'), { recursive: true })

  await build({
    ...sharedBuildOptions,
    entryPoints: [join(repoRoot, 'src', 'bin', 'attest.ts')],
    outfile: join(distDir, 'bin', 'attest.mjs'),
    banner: { js: '#!/usr/bin/env node' },
    plugins: [stripShebang],
  })
  await build({
    ...sharedBuildOptions,
    entryPoints: [join(repoRoot, 'src', 'index.ts')],
    outfile: join(distDir, 'lib', 'index.mjs'),
  })
  await build({
    ...sharedBuildOptions,
    entryPoints: [join(repoRoot, 'src', 'testerarmy.ts')],
    outfile: join(distDir, 'lib', 'testerarmy.mjs'),
  })

  await chmod(join(distDir, 'bin', 'attest.mjs'), 0o755).catch(() => undefined)
  await cp(templateSource, join(distDir, 'templates'), { recursive: true })
  await cp(join(repoRoot, 'skill'), join(distDir, 'skill'), { recursive: true })
  await mkdir(join(distDir, 'scripts'), { recursive: true })
  await cp(join(repoRoot, 'scripts', 'install-skill.mjs'), join(distDir, 'scripts', 'install-skill.mjs'))
  await writePackageJson(rootPackage)
  await writeReadme()

  const check = await run(process.execPath, [join(repoRoot, 'scripts', 'check-skill.mjs')])
  if (check.stdout) {
    process.stdout.write(check.stdout)
  }
  if (check.stderr) {
    process.stderr.write(check.stderr)
  }
  if (check.code !== 0) {
    throw new Error('skill check failed; fix skill/SKILL.md or its references before building')
  }

  const useNpmCli = Boolean(process.env.npm_execpath)
  const useShell = process.platform === 'win32' && !useNpmCli
  const npmCommand = useNpmCli ? process.execPath : 'npm'
  const packDestination = useShell ? `"${distDir}"` : distDir
  const npmArgs = useNpmCli
    ? [process.env.npm_execpath, 'pack', '--pack-destination', packDestination]
    : ['pack', '--pack-destination', packDestination]
  const pack = await run(npmCommand, npmArgs, {
    cwd: distDir,
    shell: useShell,
    timeoutMs: 180_000,
  })
  if (pack.stdout) {
    process.stdout.write(pack.stdout)
  }
  if (pack.stderr) {
    process.stderr.write(pack.stderr)
  }
  if (pack.code !== 0) {
    throw new Error(`npm pack failed with exit code ${pack.code}`)
  }

  const entries = await readdir(distDir)
  const tarball = entries.find((entry) => /^attest-\d+\.\d+\.\d+.*\.tgz$/.test(entry))
  if (!tarball) {
    throw new Error(`npm pack did not leave a tarball in ${distDir}`)
  }

  process.stdout.write(`build-dist: attest@${rootPackage.version} -> dist/ (${tarball})\n`)
}

main().catch((error) => {
  console.error(`build-dist: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})

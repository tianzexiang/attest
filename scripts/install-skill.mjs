#!/usr/bin/env node
// Installs the attest skill bundle into an .agents skills directory:
//
//   <target>/
//     SKILL.md  references/   ← what the agent loads for /attest
//     tool/                     ← self-contained CLI + its dependencies
//     bin/attest[.cmd]          ← launcher for plain `attest`
//
// Usage:
//   node scripts/install-skill.mjs [--project | --target <dir>]
//                                  [--registry <url>]
//                                  [--skip-deps] [--skip-browser]
//
// Default target is ~/.agents/skills/attest; --project uses <cwd>/.agents/skills/attest.
import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { cp, mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_REGISTRY = 'https://registry.npmjs.org/'

function parseArgs(argv) {
  const options = { project: false, skipDeps: false, skipBrowser: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--project') {
      options.project = true
    } else if (arg === '--target') {
      options.target = argv[(index += 1)]
    } else if (arg === '--registry') {
      options.registry = argv[(index += 1)]
    } else if (arg === '--skip-deps') {
      options.skipDeps = true
    } else if (arg === '--skip-browser') {
      options.skipBrowser = true
    } else if (arg === '--help' || arg === '-h') {
      options.help = true
    } else {
      throw new Error(`unknown option "${arg}"; see --help`)
    }
  }
  return options
}

function resolveDistDir() {
  const scriptDir = dirname(fileURLToPath(import.meta.url))
  // Repo checkout: <repo>/scripts → <repo>/dist. Installed build: <dist>/scripts → <dist>.
  const candidates = [join(scriptDir, '..', 'dist'), join(scriptDir, '..')]
  const distDir = candidates.find((candidate) => existsSync(join(candidate, 'bin', 'attest.mjs')))
  if (!distDir) {
    throw new Error(
      `attest build not found next to ${scriptDir}; run "npm run build:dist" in the attest repository first`,
    )
  }
  return resolve(distDir)
}

function runCapture(command, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString()
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) {
        resolvePromise(stdout)
      } else {
        reject(new Error(`${command} exited with code ${code}`))
      }
    })
  })
}

function runInherit(command, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      shell: process.platform === 'win32',
      stdio: 'inherit',
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) {
        resolvePromise()
      } else {
        reject(new Error(`${command} exited with code ${code}`))
      }
    })
  })
}

async function chromiumInstalled(toolDir) {
  try {
    const stdout = await runCapture(
      process.execPath,
      [
        '-e',
        "const {chromium}=require('playwright');console.log(require('fs').existsSync(chromium.executablePath())?'yes':'no')",
      ],
      { cwd: toolDir },
    )
    return stdout.trim() === 'yes'
  } catch {
    return false
  }
}

async function main() {
  const nodeMajor = Number(process.versions.node.split('.')[0])
  if (nodeMajor < 22) {
    throw new Error(
      `attest requires Node.js 22 or newer, found ${process.versions.node}; upgrade Node first`,
    )
  }

  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    process.stdout.write(`Usage: node install-skill.mjs [options]

Options:
  --project          install into <cwd>/.agents/skills/attest instead of ~/.agents/skills/attest
  --target <dir>     install into an explicit directory
  --registry <url>   npm registry for the tool dependencies (default ${DEFAULT_REGISTRY})
  --skip-deps        do not npm-install the tool dependencies
  --skip-browser     do not check or install the Playwright Chromium browser
`)
    return
  }

  const distDir = resolveDistDir()
  for (const required of ['bin/attest.mjs', 'lib/index.mjs', 'skill/SKILL.md', 'templates/project']) {
    if (!existsSync(join(distDir, required))) {
      throw new Error(`dist is incomplete: ${join(distDir, required)} is missing; run "npm run build:dist" first`)
    }
  }

  const target = options.target
    ? resolve(options.target)
    : options.project
      ? join(process.cwd(), '.agents', 'skills', 'attest')
      : join(homedir(), '.agents', 'skills', 'attest')

  await mkdir(target, { recursive: true })
  await cp(join(distDir, 'skill'), target, { recursive: true, force: true })

  const toolDir = join(target, 'tool')
  await mkdir(toolDir, { recursive: true })
  for (const entry of ['bin', 'lib', 'templates', 'package.json', 'README.md']) {
    const source = join(distDir, entry)
    if (!existsSync(source)) continue
    if (statSync(source).isDirectory()) {
      await cp(source, join(toolDir, entry), { recursive: true, force: true })
    } else {
      await cp(source, join(toolDir, entry), { force: true })
    }
  }

  const binDir = join(target, 'bin')
  await mkdir(binDir, { recursive: true })
  await writeFile(
    join(binDir, 'attest'),
    `#!/bin/sh\nexec node "$(dirname "$0")/../tool/bin/attest.mjs" "$@"\n`,
    { mode: 0o755 },
  )
  await writeFile(
    join(binDir, 'attest.cmd'),
    `@echo off\r\nnode "%~dp0..\\tool\\bin\\attest.mjs" %*\r\n`,
  )

  if (!options.skipDeps) {
    await runInherit('npm', ['install', '--omit=dev', '--no-audit', '--no-fund', `--registry=${options.registry ?? DEFAULT_REGISTRY}`], { cwd: toolDir })
  }

  if (!options.skipDeps && !options.skipBrowser && !(await chromiumInstalled(toolDir))) {
    try {
      await runInherit(process.execPath, [join(toolDir, 'node_modules', 'playwright', 'cli.js'), 'install', 'chromium'], { cwd: toolDir })
    } catch (error) {
      // The skill is installed; be loud about the missing browser instead of
      // failing the whole install, and name the standard mirror fix.
      process.stderr.write(
        `warning: Playwright Chromium download failed (${error instanceof Error ? error.message : String(error)}).\n` +
          'attest cannot run tests until Chromium is installed. Behind a restricted network, retry with a mirror:\n' +
          '  PLAYWRIGHT_DOWNLOAD_HOST=https://npmmirror.com/mirrors/playwright/ node install-skill.mjs ...\n',
      )
    }
  }

  const launcher = process.platform === 'win32' ? join(binDir, 'attest.cmd') : join(binDir, 'attest')
  process.stdout.write(`attest skill installed at ${target}\n`)
  process.stdout.write(`- skill (/attest): ${join(target, 'SKILL.md')}\n`)
  process.stdout.write(`- cli:  node "${join(toolDir, 'bin', 'attest.mjs')}" <command>\n`)
  process.stdout.write(`- PATH: add "${binDir}" to PATH to use plain \`attest\` (${launcher})\n`)
}

main().catch((error) => {
  console.error(`install-skill: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})

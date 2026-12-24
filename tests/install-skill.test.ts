import { exec } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const execAsync = promisify(exec)
const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const installer = join(repoRoot, 'scripts', 'install-skill.mjs')

// A unique directory per run: reusing one fixed path turned rmdir into an
// EBUSY lottery whenever a previous run's handle lingered on Windows. It
// stays inside the repo so --skip-deps still resolves packages from the
// repo's own node_modules while walking up from the installed tool.
let bundleRoot: string

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Best effort: a lingering handle must not fail the suite; the dir is temp. */
async function removeBestEffort(dir: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await rm(dir, { recursive: true, force: true })
      return
    } catch {
      await sleep(200 * (attempt + 1))
    }
  }
}

beforeAll(async () => {
  bundleRoot = await mkdtemp(join(repoRoot, '.tmp-install-skill-'))
  const target = join(bundleRoot, 'skills', 'attest')
  const install = await execAsync(
    `${process.execPath} "${installer}" --target "${target}" --skip-deps --skip-browser`,
    { cwd: repoRoot, maxBuffer: 4 * 1024 * 1024 },
  )
  expect(install.stderr).toBe('')
}, 120_000)

afterAll(async () => {
  if (bundleRoot) {
    await removeBestEffort(bundleRoot)
  }
})

describe('install-skill', () => {
  it('installs the skill bundle with tool and launchers', async () => {
    const target = join(bundleRoot, 'skills', 'attest')
    const skill = await readFile(join(target, 'SKILL.md'), 'utf8')
    expect(skill).toContain('name: attest')
    expect(skill).toBe(await readFile(join(repoRoot, 'skill', 'SKILL.md'), 'utf8'))
    await readFile(join(target, 'references', 'workspace.md'))
    await readFile(join(target, 'tool', 'bin', 'attest.mjs'))
    await readFile(join(target, 'tool', 'lib', 'index.mjs'))
    await readFile(join(target, 'tool', 'lib', 'testerarmy.mjs'))
    await readFile(join(target, 'tool', 'templates', 'project', 'e2e.config.ts'))
    await readFile(join(target, 'tool', 'package.json'))

    const launcher = await readFile(join(target, 'bin', 'attest'), 'utf8')
    expect(launcher.startsWith('#!/bin/sh')).toBe(true)
    expect(launcher).toContain('tool/bin/attest.mjs')
    const cmd = await readFile(join(target, 'bin', 'attest.cmd'), 'utf8')
    expect(cmd).toContain('tool\\bin\\attest.mjs')
  })

  it('launches the bundled CLI through the launcher', async () => {
    const target = join(bundleRoot, 'skills', 'attest')
    const launcher =
      process.platform === 'win32'
        ? join(target, 'bin', 'attest.cmd')
        : join(target, 'bin', 'attest')
    const run = await execAsync(`"${launcher}" --version`, {
      cwd: repoRoot,
      maxBuffer: 1024 * 1024,
    })
    expect(run.stdout.trim()).toBe('0.1.0')
  })

  it('installs through the attest install-skill command', async () => {
    const target = join(bundleRoot, 'skills', 'cli-attest')
    const bin = join(repoRoot, 'dist', 'bin', 'attest.mjs')
    const run = await execAsync(
      `${process.execPath} "${bin}" install-skill --target "${target}" --skip-deps --skip-browser`,
      { cwd: repoRoot, maxBuffer: 4 * 1024 * 1024 },
    )

    expect(run.stdout).toContain(`attest skill installed at ${target}`)
    await readFile(join(target, 'SKILL.md'))
    await readFile(join(target, 'tool', 'bin', 'attest.mjs'))
    await readFile(join(target, 'bin', 'attest.cmd'))
  })
})

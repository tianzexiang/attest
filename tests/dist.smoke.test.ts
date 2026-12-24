import { execFile } from 'node:child_process'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const distDir = join(repoRoot, 'dist')
const binPath = join(distDir, 'bin', 'attest.mjs')

interface RunResult {
  code: number
  stdout: string
  stderr: string
}

async function run(
  command: string,
  args: string[],
  options: { cwd?: string } = {},
): Promise<RunResult> {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      cwd: options.cwd ?? repoRoot,
      maxBuffer: 50 * 1024 * 1024,
    })
    return { code: 0, stdout, stderr }
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string }
    return {
      code: typeof failure.code === 'number' ? failure.code : 1,
      stdout: failure.stdout ?? '',
      stderr: failure.stderr ?? '',
    }
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

describe('dist smoke', () => {
  it('writes the bundled CLI, libraries, templates, and skill', async () => {
    expect(await pathExists(binPath)).toBe(true)
    expect(await pathExists(join(distDir, 'lib', 'index.mjs'))).toBe(true)
    expect(await pathExists(join(distDir, 'lib', 'testerarmy.mjs'))).toBe(true)
    expect(await pathExists(join(distDir, 'skill', 'SKILL.md'))).toBe(true)
    expect(await pathExists(join(distDir, 'templates', 'project', 'cases'))).toBe(true)
    expect(await pathExists(join(distDir, 'templates', 'project', 'tests'))).toBe(true)
  })

  it('writes a package.json with bin, exports, and runtime dependencies', async () => {
    const rootPackage = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8')) as {
      version: string
      dependencies: Record<string, string>
    }
    const distPackage = JSON.parse(await readFile(join(distDir, 'package.json'), 'utf8')) as {
      name: string
      version: string
      type: string
      bin: Record<string, string>
      exports: Record<string, string>
      dependencies: Record<string, string>
    }

    expect(distPackage.name).toBe('attest')
    expect(distPackage.version).toBe(rootPackage.version)
    expect(distPackage.type).toBe('module')
    expect(distPackage.bin.attest).toBe('bin/attest.mjs')
    expect(distPackage.exports['.']).toBe('./lib/index.mjs')
    expect(distPackage.exports['./testerarmy']).toBe('./lib/testerarmy.mjs')

    for (const dependency of ['e2e', '@e2e-dev/web', 'playwright', 'commander', 'zod', 'ai', '@ai-sdk/openai-compatible']) {
      expect(distPackage.dependencies[dependency]).toBe(rootPackage.dependencies[dependency])
    }
  })

  it('starts the bundle with exactly one shebang', async () => {
    const lines = (await readFile(binPath, 'utf8')).split(/\r?\n/)

    expect(lines[0]).toBe('#!/usr/bin/env node')
    expect(lines[1]).not.toBe('#!/usr/bin/env node')
  })

  it('runs the bundled CLI with --help', async () => {
    const help = await run(process.execPath, [binPath, '--help'])

    expect(help.code, `${help.stdout}\n${help.stderr}`).toBe(0)
    expect(help.stdout).toMatch(/usage/i)
    expect(help.stdout).toContain('attest')
  })

  it('leaves the packed tarball in dist', async () => {
    const entries = await readdir(distDir)
    const tarball = entries.find((entry) => /^attest-\d+\.\d+\.\d+.*\.tgz$/.test(entry))

    expect(tarball, `dist entries: ${entries.join(', ')}`).toBeDefined()
    const info = await stat(join(distDir, tarball as string))
    expect(info.size).toBeGreaterThan(0)
  })
})

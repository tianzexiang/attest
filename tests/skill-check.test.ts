import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { withTempDir } from './helpers/temp'

const execFileAsync = promisify(execFile)
const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const checkScript = join(repoRoot, 'scripts', 'check-skill.mjs')
const goodFixture = join(repoRoot, 'tests', 'fixtures', 'skill-good')

interface CheckResult {
  code: number
  stdout: string
  stderr: string
}

async function runCheck(skillDir: string): Promise<CheckResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [checkScript, skillDir], {
      cwd: repoRoot,
      maxBuffer: 10 * 1024 * 1024,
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

async function copyGoodFixture(dir: string): Promise<void> {
  for (const relative of ['SKILL.md', 'references/workspace.md', 'references/state.md']) {
    const target = join(dir, relative)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, await readFile(join(goodFixture, relative), 'utf8'))
  }
}

async function updateSkill(dir: string, update: (content: string) => string): Promise<void> {
  const path = join(dir, 'SKILL.md')
  await writeFile(path, update(await readFile(path, 'utf8')))
}

describe('check-skill', () => {
  it('accepts a skill with frontmatter, triggers, and direct references', async () => {
    await withTempDir(async (dir) => {
      await copyGoodFixture(dir)

      const result = await runCheck(dir)

      expect(result.code, result.stderr).toBe(0)
      expect(result.stdout).toContain('OK')
    })
  })

  it('rejects a description without a required trigger', async () => {
    await withTempDir(async (dir) => {
      await copyGoodFixture(dir)
      await updateSkill(dir, (content) =>
        content.replace(
          'Run Attest E2E 端到端 跑测试 测试环境 测试报告.',
          'Run Attest E2E 端到端 跑测试 测试环境.',
        ),
      )

      const result = await runCheck(dir)

      expect(result.code).toBe(1)
      expect(result.stderr).toContain('missing trigger')
      expect(result.stderr).toContain('测试报告')
    })
  })

  it('rejects a main body longer than 100 lines', async () => {
    await withTempDir(async (dir) => {
      await copyGoodFixture(dir)
      const extra = Array.from({ length: 101 }, (_, index) => `extra line ${index + 1}`).join('\n')
      await writeFile(join(dir, 'SKILL.md'), `${await readFile(join(dir, 'SKILL.md'), 'utf8')}\n${extra}\n`)

      const result = await runCheck(dir)

      expect(result.code).toBe(1)
      expect(result.stderr).toContain('100')
    })
  })

  it('rejects a reference that does not exist', async () => {
    await withTempDir(async (dir) => {
      await copyGoodFixture(dir)
      await updateSkill(dir, (content) =>
        content.replace('references/workspace.md', 'references/missing.md'),
      )

      const result = await runCheck(dir)

      expect(result.code).toBe(1)
      expect(result.stderr).toContain('references/missing.md')
      expect(result.stderr).toContain('does not exist')
    })
  })

  it('rejects a reference that links to another reference', async () => {
    await withTempDir(async (dir) => {
      await copyGoodFixture(dir)
      await writeFile(
        join(dir, 'references', 'workspace.md'),
        `${await readFile(join(dir, 'references', 'workspace.md'), 'utf8')}\nSee [state](references/state.md).\n`,
      )

      const result = await runCheck(dir)

      expect(result.code).toBe(1)
      expect(result.stderr).toContain('nested reference')
      expect(result.stderr).toContain('references/state.md')
    })
  })

  it('rejects a body line that is a bare prohibition', async () => {
    await withTempDir(async (dir) => {
      await copyGoodFixture(dir)
      await writeFile(
        join(dir, 'SKILL.md'),
        `${await readFile(join(dir, 'SKILL.md'), 'utf8')}\n不要直接改 project.json。\n`,
      )

      const result = await runCheck(dir)

      expect(result.code).toBe(1)
      expect(result.stderr).toContain('bare prohibition')
      expect(result.stderr).toContain('不要直接改')
    })
  })

  it('rejects a skill whose frontmatter name is not attest', async () => {
    await withTempDir(async (dir) => {
      await copyGoodFixture(dir)
      await updateSkill(dir, (content) => content.replace('name: attest', 'name: another-tool'))

      const result = await runCheck(dir)

      expect(result.code).toBe(1)
      expect(result.stderr).toContain('attest')
      expect(result.stderr).toContain('name')
    })
  })

  it('accepts the skill shipped in this repository', async () => {
    const result = await runCheck(join(repoRoot, 'skill'))

    expect(result.code, result.stderr).toBe(0)
  })
})

import { existsSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { main } from '../src/cli'
import { runInit } from '../src/commands/init'
import { runList } from '../src/commands/list'
import { runWorkspace } from '../src/commands/workspace'
import type { ProjectConfig } from '../src/types'
import { WORKSPACE_DIR_NAME } from '../src/workspace'
import { withTempDir } from './helpers/temp'

const INIT_FILES = [
  'cases/EXAMPLE.md',
  'tests/EXAMPLE.e2e.ts',
  'tests/_state.ts',
  'e2e.config.ts',
  'package.json',
  'E2E_GUIDE.md',
]

const PROJECT_DIRS = [
  'cases',
  'tests',
  'reports',
  'state',
  'logs',
  'screenshots',
  'screenshots/results',
  'screenshots/tmp',
]

async function makeCodeDir(root: string, name = 'kdocs'): Promise<string> {
  const codeDir = join(root, 'code', name)
  await mkdir(codeDir, { recursive: true })
  return codeDir
}

function captureStdio(): { stdout: string[]; stderr: string[]; restore: () => void } {
  const stdout: string[] = []
  const stderr: string[] = []
  const outSpy = vi
    .spyOn(process.stdout, 'write')
    .mockImplementation(((chunk: unknown) => {
      stdout.push(String(chunk))
      return true
    }) as never)
  const errSpy = vi
    .spyOn(process.stderr, 'write')
    .mockImplementation(((chunk: unknown) => {
      stderr.push(String(chunk))
      return true
    }) as never)
  return {
    stdout,
    stderr,
    restore: () => {
      outSpy.mockRestore()
      errSpy.mockRestore()
    },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('attest init', () => {
  it('creates a workspace, project dirs, config and templates', async () => {
    await withTempDir(async (root) => {
      const codeDir = await makeCodeDir(root, 'kdocs-app')
      const io = captureStdio()
      try {
        const result = await runInit({
          workspace: root,
          project: 'demo',
          codeDir,
          url: 'https://www.kdocs.cn/l/test',
          proxy: '8899',
          yes: true,
          json: true,
        })

        expect(result.ok).toBe(true)
        const data = result.data as { workspace: string; project: string }
        const workspaceDir = join(root, WORKSPACE_DIR_NAME)
        const projectDir = join(workspaceDir, 'projects', 'demo')
        expect(data.workspace).toBe(workspaceDir)
        expect(data.project).toBe(projectDir)

        for (const dir of PROJECT_DIRS) {
          expect((await stat(join(projectDir, dir))).isDirectory()).toBe(true)
        }
        for (const file of INIT_FILES) {
          expect((await stat(join(projectDir, file))).isFile()).toBe(true)
        }

        const config = JSON.parse(
          await readFile(join(projectDir, 'project.json'), 'utf8'),
        ) as ProjectConfig
        expect(config.tool).toBe('attest')
        expect(config.project).toBe('demo')
        expect(config.codeDir).toBe(codeDir)
        expect(config.envs.test.url).toBe('https://www.kdocs.cn/l/test')
        expect(config.envs.test.tier).toBe('test')
        expect(config.envs.local.tier).toBe('dev')
        expect(config.envs.local.proxy).toBe('http://127.0.0.1:8899')
        expect(config.envs.test.proxy).toBe('http://127.0.0.1:8899')
        expect(config.envs.prod.tier).toBe('prod')
        expect(config.envs.prod.proxy).toBeUndefined()
        expect(config.defaultEnv).toBe('test')
        expect(config.envs.local.setup?.verify).toContain('curl -x http://127.0.0.1:8899')
        expect(config.loginUrl).toBe('https://account.wps.cn')
        expect(config.testDir).toBe('tests')
        expect(config.caseDir).toBe('cases')

        const workspace = JSON.parse(
          await readFile(join(workspaceDir, 'workspace.json'), 'utf8'),
        )
        expect(workspace.projects).toEqual(['demo'])

        // init links the tool's runtime once at the workspace root; projects
        // resolve it by walking up, so they carry no node_modules of their own.
        expect(
          JSON.parse(
            await readFile(join(workspaceDir, 'node_modules', 'e2e', 'package.json'), 'utf8'),
          ),
        ).toMatchObject({ name: 'e2e' })
        expect(
          JSON.parse(
            await readFile(
              join(workspaceDir, 'node_modules', 'attest', 'package.json'),
              'utf8',
            ),
          ),
        ).toMatchObject({ name: 'attest' })
        expect(existsSync(join(projectDir, 'node_modules'))).toBe(false)

        const pkg = JSON.parse(await readFile(join(projectDir, 'package.json'), 'utf8'))
        expect(pkg.dependencies).toBeUndefined()
        expect(pkg.devDependencies).toBeUndefined()
        expect(pkg.scripts['test:e2e']).toContain('attest run --project demo')

        const e2eConfig = await readFile(join(projectDir, 'e2e.config.ts'), 'utf8')
        expect(e2eConfig).toContain("from 'attest/testerarmy'")
        expect(e2eConfig).toContain('createAttachProvider')
        expect(e2eConfig).toContain('createProxyProvider({')
        expect(e2eConfig).toContain('process.env.ATTEST_CDP_ENDPOINT')
        expect(e2eConfig).toContain('projectId: \'demo\'')
        expect(e2eConfig).toContain('process.env.ATTEST_PROXY_URL')
        expect(e2eConfig).toContain('process.env.ATTEST_BASE_URL!')
        expect(e2eConfig).toContain('createOpenAICompatible')
        expect(e2eConfig).toContain('fetchModel')
        expect(e2eConfig).toContain("tool_choice")
        expect(e2eConfig).toContain('ATTEST_MODEL')

        const stateHelper = await readFile(join(projectDir, 'tests', '_state.ts'), 'utf8')
        expect(stateHelper).toContain('process.env.ATTEST_STATES')
        expect(stateHelper).toContain('ATTEST_ENV_COOKIES')
        expect(stateHelper).toContain('clearCookies')
        expect(stateHelper).toContain('applyStateToTesterArmyBrowser')
      } finally {
        io.restore()
      }
    })
  })

  it('writes a direct proxy when --proxy none is given', async () => {
    await withTempDir(async (root) => {
      const codeDir = await makeCodeDir(root)
      const result = await runInit({
        workspace: root,
        project: 'local-app',
        codeDir,
        url: 'http://127.0.0.1:3000',
        proxy: 'none',
        yes: true,
      })

      expect(result.ok).toBe(true)
      const projectDir = (result.data as { project: string }).project
      const config = JSON.parse(
        await readFile(join(projectDir, 'project.json'), 'utf8'),
      ) as ProjectConfig
      expect(config.envs.local.proxy).toBeNull()
      expect(config.envs.test.proxy).toBeNull()
      expect(config.envs.prod.proxy).toBeUndefined()
    })
  })

  it('defaults the project name to the code directory basename', async () => {
    await withTempDir(async (root) => {
      const codeDir = await makeCodeDir(root, 'my-app')
      const result = await runInit({
        workspace: root,
        codeDir,
        url: 'https://www.kdocs.cn/l/test',
        yes: true,
        json: true,
      })

      expect(result.ok).toBe(true)
      expect((result.data as { project: string }).project).toBe(
        join(root, WORKSPACE_DIR_NAME, 'projects', 'my-app'),
      )
    })
  })

  it('defaults to kdocs when no code directory is given', async () => {
    await withTempDir(async (root) => {
      const result = await runInit({
        workspace: root,
        url: 'https://www.kdocs.cn/l/test',
        yes: true,
        json: true,
      })

      expect(result.ok).toBe(true)
      expect((result.data as { project: string }).project).toBe(
        join(root, WORKSPACE_DIR_NAME, 'projects', 'kdocs'),
      )
    })
  })

  it('warns and uses a placeholder url when --url is absent', async () => {
    await withTempDir(async (root) => {
      const codeDir = await makeCodeDir(root)
      const io = captureStdio()
      try {
        const result = await runInit({
          workspace: root,
          project: 'demo',
          codeDir,
          yes: true,
          json: true,
        })

        expect(result.ok).toBe(true)
        expect(io.stderr.join('')).toContain('https://www.kdocs.cn/l/example')
        const config = JSON.parse(
          await readFile(
            join(root, WORKSPACE_DIR_NAME, 'projects', 'demo', 'project.json'),
            'utf8',
          ),
        ) as ProjectConfig
        expect(config.envs.test.url).toBe('https://www.kdocs.cn/l/example')
      } finally {
        io.restore()
      }
    })
  })

  it('reuses an existing workspace at an explicit root', async () => {
    await withTempDir(async (root) => {
      const codeDir = await makeCodeDir(root)
      const first = await runInit({
        workspace: root,
        project: 'one',
        codeDir,
        url: 'https://www.kdocs.cn/l/test',
        yes: true,
      })
      const workspaceDir = (first.data as { workspace: string }).workspace

      const second = await runInit({
        workspace: root,
        project: 'two',
        codeDir,
        url: 'https://www.kdocs.cn/l/test',
        yes: true,
      })

      expect((second.data as { workspace: string }).workspace).toBe(workspaceDir)
      const marker = JSON.parse(
        await readFile(join(workspaceDir, 'workspace.json'), 'utf8'),
      )
      expect(marker.projects).toEqual(['one', 'two'])
    })
  })

  it('is idempotent and does not overwrite edited files', async () => {
    await withTempDir(async (root) => {
      const codeDir = await makeCodeDir(root)
      const options = {
        workspace: root,
        project: 'demo',
        codeDir,
        url: 'https://www.kdocs.cn/l/test',
        yes: true,
      }
      const first = await runInit(options)
      const projectDir = (first.data as { project: string }).project

      const guide = join(projectDir, 'E2E_GUIDE.md')
      await writeFile(guide, 'edited by the user\n', 'utf8')

      const second = await runInit(options)

      expect(second.ok).toBe(true)
      expect(await readFile(guide, 'utf8')).toBe('edited by the user\n')
      const marker = JSON.parse(
        await readFile(join(root, WORKSPACE_DIR_NAME, 'workspace.json'), 'utf8'),
      )
      expect(marker.projects).toEqual(['demo'])
    })
  })

  it('ignores runtime reports, state, and logs in the workspace', async () => {
    await withTempDir(async (root) => {
      await runInit({
        workspace: root,
        project: 'demo',
        url: 'https://www.kdocs.cn/l/test',
        yes: true,
      })

      const gitignore = await readFile(
        join(root, WORKSPACE_DIR_NAME, '.gitignore'),
        'utf8',
      )
      expect(gitignore).toContain('projects/*/reports/')
      expect(gitignore).toContain('projects/*/state/')
      expect(gitignore).toContain('projects/*/logs/')
      expect(gitignore).toContain('projects/*/node_modules/')
      const lines = gitignore.split(/\r?\n/).map((line) => line.trim())
      expect(lines).toContain('node_modules/')
    })
  })

  it('adds the shared runtime ignore line to an older workspace .gitignore', async () => {
    await withTempDir(async (root) => {
      const workspaceDir = join(root, WORKSPACE_DIR_NAME)
      await mkdir(workspaceDir, { recursive: true })
      await writeFile(
        join(workspaceDir, '.gitignore'),
        'custom.txt\n# attest runtime artifacts\nprojects/*/state/\n',
        'utf8',
      )

      await runInit({ workspace: root, project: 'demo', url: 'https://www.kdocs.cn/l/test', yes: true })

      const gitignore = await readFile(join(workspaceDir, '.gitignore'), 'utf8')
      const lines = gitignore.split(/\r?\n/).map((line) => line.trim())
      expect(gitignore.startsWith('custom.txt\n')).toBe(true)
      expect(lines).toContain('node_modules/')
      expect(gitignore.match(/projects\/\*\/state\//g)).toHaveLength(1)
    })
  })

  it('appends the ignore block once to an existing workspace .gitignore', async () => {
    await withTempDir(async (root) => {
      const workspaceDir = join(root, WORKSPACE_DIR_NAME)
      await mkdir(workspaceDir, { recursive: true })
      await writeFile(join(workspaceDir, '.gitignore'), 'custom.txt\n', 'utf8')
      const options = {
        workspace: root,
        project: 'demo',
        url: 'https://www.kdocs.cn/l/test',
        yes: true,
      }

      await runInit(options)
      await runInit(options)

      const gitignore = await readFile(join(workspaceDir, '.gitignore'), 'utf8')
      expect(gitignore.startsWith('custom.txt\n')).toBe(true)
      expect(gitignore.match(/projects\/\*\/state\//g)).toHaveLength(1)
    })
  })

  it('rejects a conflicting workspace marker', async () => {
    await withTempDir(async (root) => {
      const workspaceDir = join(root, WORKSPACE_DIR_NAME)
      await mkdir(workspaceDir, { recursive: true })
      await writeFile(
        join(workspaceDir, 'workspace.json'),
        `${JSON.stringify({ tool: 'other', workspaceVersion: 9, projects: [] })}\n`,
        'utf8',
      )

      await expect(
        runInit({
          workspace: root,
          project: 'demo',
          url: 'https://www.kdocs.cn/l/test',
          yes: true,
        }),
      ).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    })
  })
})

describe('attest list and workspace', () => {
  it('lists projects from the workspace marker', async () => {
    await withTempDir(async (root) => {
      const codeDir = await makeCodeDir(root)
      const init = await runInit({
        workspace: root,
        project: 'demo',
        codeDir,
        url: 'https://www.kdocs.cn/l/test',
        yes: true,
      })
      const workspaceDir = (init.data as { workspace: string }).workspace

      const result = await runList({ workspace: workspaceDir, json: true })

      expect(result.ok).toBe(true)
      const data = result.data as { workspace: string; projects: string[] }
      expect(data.workspace).toBe(workspaceDir)
      expect(data.projects).toEqual(['demo'])
      expect(result.message).toContain('demo')
    })
  })

  it('returns workspace details with configured projects', async () => {
    await withTempDir(async (root) => {
      const codeDir = await makeCodeDir(root)
      await runInit({
        workspace: root,
        project: 'demo',
        codeDir,
        url: 'https://www.kdocs.cn/l/test',
        yes: true,
      })

      const result = await runWorkspace({ workspace: root, json: true })

      expect(result.ok).toBe(true)
      const data = result.data as {
        workspace: string
        version: number
        projects: Array<{ name: string; configured: boolean }>
      }
      expect(data.workspace).toBe(join(root, WORKSPACE_DIR_NAME))
      expect(data.version).toBe(1)
      expect(data.projects).toEqual([
        expect.objectContaining({ name: 'demo', configured: true }),
      ])
    })
  })

  it('fails cleanly when no workspace can be found', async () => {
    await withTempDir(async (root) => {
      await expect(runList({ workspace: join(root, 'missing') })).rejects.toMatchObject({
        code: 'WORKSPACE_NOT_FOUND',
      })
    })
  })
})

describe('attest cli', () => {
  it('runs list --json and returns 0', async () => {
    await withTempDir(async (root) => {
      const codeDir = await makeCodeDir(root)
      const init = await runInit({
        workspace: root,
        project: 'demo',
        codeDir,
        url: 'https://www.kdocs.cn/l/test',
        yes: true,
      })
      const workspaceDir = (init.data as { workspace: string }).workspace
      const io = captureStdio()
      try {
        const code = await main(['list', '--workspace', workspaceDir, '--json'])
        expect(code).toBe(0)
        const printed = JSON.parse(io.stdout.join(''))
        expect(printed.ok).toBe(true)
        expect(printed.data.projects).toEqual(['demo'])
      } finally {
        io.restore()
      }
    })
  })

  it('prints a structured error and returns the code mapping for a missing workspace', async () => {
    await withTempDir(async (root) => {
      const io = captureStdio()
      try {
        const code = await main([
          'list',
          '--workspace',
          join(root, 'missing'),
          '--json',
        ])
        expect(code).toBe(2)
        const printed = JSON.parse(io.stdout.join(''))
        expect(printed.ok).toBe(false)
        expect(printed.code).toBe('WORKSPACE_NOT_FOUND')
      } finally {
        io.restore()
      }
    })
  })

  it('prints a non-JSON error to stderr', async () => {
    await withTempDir(async (root) => {
      const io = captureStdio()
      try {
        const code = await main(['list', '--workspace', join(root, 'missing')])
        expect(code).toBe(2)
        expect(io.stdout.join('')).toBe('')
        expect(io.stderr.join('')).toContain('WORKSPACE_NOT_FOUND')
      } finally {
        io.restore()
      }
    })
  })

  it('initializes a project through the cli', async () => {
    await withTempDir(async (root) => {
      const codeDir = await makeCodeDir(root)
      const io = captureStdio()
      try {
        const code = await main([
          'init',
          '--workspace',
          root,
          '--project',
          'cli-project',
          '--code-dir',
          codeDir,
          '--url',
          'https://www.kdocs.cn/l/test',
          '--yes',
          '--json',
        ])
        expect(code).toBe(0)
        const printed = JSON.parse(io.stdout.join(''))
        expect(printed.ok).toBe(true)
        expect(printed.data.project).toBe(
          join(root, WORKSPACE_DIR_NAME, 'projects', 'cli-project'),
        )
      } finally {
        io.restore()
      }
    })
  })

  it('prints help and returns 0 without exiting the process', async () => {
    const io = captureStdio()
    try {
      const code = await main(['--help'])
      expect(code).toBe(0)
      expect(io.stdout.join('')).toContain('Usage: attest')
    } finally {
      io.restore()
    }
  })

  it('returns a usage error for an unknown option instead of exiting', async () => {
    const io = captureStdio()
    try {
      const code = await main(['list', '--bogus'])
      expect(code).not.toBe(0)
      expect(io.stderr.join('')).toContain('bogus')
    } finally {
      io.restore()
    }
  })
})

import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AttestError } from '../src/core/result'
import {
  WORKSPACE_DIR_NAME,
  WORKSPACE_FILE_NAME,
  createWorkspace,
  ensureWorkspaceGitignore,
  findWorkspace,
  loadWorkspace,
  projectDir,
  registerProject,
  resolveWorkspace,
} from '../src/workspace'
import { withTempDir } from './helpers/temp'

function captureError(fn: () => unknown): AttestError {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(AttestError)
    return error as AttestError
  }
  throw new Error('expected a synchronous AttestError')
}

async function expectAttestError(
  promise: Promise<unknown>,
  code: string,
): Promise<AttestError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(AttestError)
    expect((error as AttestError).code).toBe(code)
    return error as AttestError
  }
  throw new Error(`expected AttestError ${code}`)
}

describe('workspace', () => {
  it('creates .attest/workspace.json and projects/', async () => {
    await withTempDir(async (root) => {
      const { workspaceDir, workspace } = await createWorkspace(root)

      expect(workspaceDir).toBe(join(root, WORKSPACE_DIR_NAME))
      expect(workspace).toEqual({ tool: 'attest', workspaceVersion: 1, projects: [] })

      const marker = join(workspaceDir, WORKSPACE_FILE_NAME)
      const raw = JSON.parse(await readFile(marker, 'utf8'))
      expect(raw).toEqual({ tool: 'attest', workspaceVersion: 1, projects: [] })
      expect((await stat(join(workspaceDir, 'projects'))).isDirectory()).toBe(true)
    })
  })

  it('uses an existing .attest directory directly', async () => {
    await withTempDir(async (root) => {
      const created = await createWorkspace(root)
      const again = await createWorkspace(created.workspaceDir)

      expect(again.workspaceDir).toBe(created.workspaceDir)
      expect(again.workspace.projects).toEqual([])
    })
  })

  it('is idempotent', async () => {
    await withTempDir(async (root) => {
      const first = await createWorkspace(root)
      const second = await createWorkspace(root)

      expect(second.workspaceDir).toBe(first.workspaceDir)
      expect(second.workspace).toEqual(first.workspace)
    })
  })

  it('finds the workspace from nested directories', async () => {
    await withTempDir(async (root) => {
      const { workspaceDir } = await createWorkspace(root)
      const nested = join(workspaceDir, 'projects', 'kdocs', 'tests')
      await mkdir(nested, { recursive: true })

      expect(findWorkspace(nested)).toBe(workspaceDir)
      expect(findWorkspace(workspaceDir)).toBe(workspaceDir)
      expect(findWorkspace(root)).toBe(workspaceDir)
    })
  })

  it('returns null when no workspace exists above the start directory', async () => {
    await withTempDir(async (root) => {
      const nested = join(root, 'a', 'b')
      await mkdir(nested, { recursive: true })

      expect(findWorkspace(nested)).toBeNull()
    })
  })

  it('resolveWorkspace prefers an explicit workspace', async () => {
    await withTempDir(async (root) => {
      const first = await createWorkspace(join(root, 'first'))
      const second = await createWorkspace(join(root, 'second'))

      expect(resolveWorkspace(first.workspaceDir, second.workspaceDir)).toBe(first.workspaceDir)
      expect(resolveWorkspace(join(root, 'second'), first.workspaceDir)).toBe(second.workspaceDir)
    })
  })

  it('resolveWorkspace walks upward when no explicit workspace is given', async () => {
    await withTempDir(async (root) => {
      const { workspaceDir } = await createWorkspace(root)
      const nested = join(workspaceDir, 'projects', 'kdocs')
      await mkdir(nested, { recursive: true })

      expect(resolveWorkspace(undefined, nested)).toBe(workspaceDir)
    })
  })

  it('resolveWorkspace throws WORKSPACE_NOT_FOUND without a marker', async () => {
    await withTempDir(async (root) => {
      const error = captureError(() => resolveWorkspace(undefined, root))
      expect(error.code).toBe('WORKSPACE_NOT_FOUND')
      expect(error.action?.command).toBe('attest init')
    })
  })

  it('rejects a mismatched workspace marker with WORKSPACE_CONFLICT', async () => {
    await withTempDir(async (root) => {
      const workspaceDir = join(root, WORKSPACE_DIR_NAME)
      await mkdir(workspaceDir, { recursive: true })
      await writeMarker(workspaceDir, { tool: 'other', workspaceVersion: 1, projects: [] })

      const error = captureError(() => loadWorkspace(workspaceDir))
      expect(error.code).toBe('WORKSPACE_CONFLICT')
      expect(error.message).toContain('workspace.json')
    })
  })

  it('does not overwrite a conflicting marker', async () => {
    await withTempDir(async (root) => {
      const workspaceDir = join(root, WORKSPACE_DIR_NAME)
      await mkdir(workspaceDir, { recursive: true })
      await writeMarker(workspaceDir, { tool: 'other', workspaceVersion: 2, projects: [] })

      await expectAttestError(createWorkspace(root), 'WORKSPACE_CONFLICT')

      const raw = JSON.parse(await readFile(join(workspaceDir, WORKSPACE_FILE_NAME), 'utf8'))
      expect(raw.tool).toBe('other')
    })
  })

  it('registers a project once', async () => {
    await withTempDir(async (root) => {
      const { workspaceDir } = await createWorkspace(root)

      await registerProject(workspaceDir, 'kdocs')
      const workspace = await registerProject(workspaceDir, 'kdocs')

      expect(workspace.projects).toEqual(['kdocs'])
      expect(loadWorkspace(workspaceDir).projects).toEqual(['kdocs'])
    })
  })

  it('migrates a legacy attest-workspace to .attest on discovery', async () => {
    await withTempDir(async (root) => {
      const legacy = join(root, 'attest-workspace')
      await mkdir(join(legacy, 'projects', 'kdocs'), { recursive: true })
      await writeMarker(legacy, { tool: 'attest', workspaceVersion: 1, projects: ['kdocs'] })

      const found = findWorkspace(root)

      expect(found).toBe(join(root, WORKSPACE_DIR_NAME))
      expect((await stat(join(found as string, 'projects', 'kdocs'))).isDirectory()).toBe(true)
      expect(JSON.parse(await readFile(join(found as string, WORKSPACE_FILE_NAME), 'utf8'))).toMatchObject({
        projects: ['kdocs'],
      })
      await expect(stat(legacy)).rejects.toMatchObject({ code: 'ENOENT' })
    })
  })

  it('keeps the legacy directory untouched when .attest already exists', async () => {
    await withTempDir(async (root) => {
      const modern = await createWorkspace(root)
      const legacy = join(root, 'attest-workspace')
      await mkdir(legacy, { recursive: true })
      await writeMarker(legacy, { tool: 'attest', workspaceVersion: 1, projects: ['old'] })

      expect(findWorkspace(root)).toBe(modern.workspaceDir)
      expect((await stat(legacy)).isDirectory()).toBe(true)
    })
  })

  it('createWorkspace adopts a legacy workspace next to it', async () => {
    await withTempDir(async (root) => {
      const legacy = join(root, 'attest-workspace')
      await mkdir(legacy, { recursive: true })
      await writeMarker(legacy, { tool: 'attest', workspaceVersion: 1, projects: ['kdocs'] })

      const { workspaceDir, workspace } = await createWorkspace(root)

      expect(workspaceDir).toBe(join(root, WORKSPACE_DIR_NAME))
      expect(workspace.projects).toEqual(['kdocs'])
      await expect(stat(legacy)).rejects.toMatchObject({ code: 'ENOENT' })
    })
  })

  it('builds project paths under projects/', async () => {
    expect(projectDir('/ws/.attest', 'kdocs')).toBe(
      join('/ws/.attest', 'projects', 'kdocs'),
    )
  })
})

describe('ensureWorkspaceGitignore', () => {
  it('writes the whole ignore block for a new workspace', async () => {
    await withTempDir(async (root) => {
      const workspaceDir = join(root, WORKSPACE_DIR_NAME)
      await mkdir(workspaceDir, { recursive: true })

      await ensureWorkspaceGitignore(workspaceDir)

      const lines = (await readFile(join(workspaceDir, '.gitignore'), 'utf8'))
        .split(/\r?\n/)
        .map((line) => line.trim())
      expect(lines).toContain('node_modules/')
      expect(lines).toContain('projects/*/state/')
      expect(lines).toContain('projects/*/screenshots/tmp/')
      expect(lines).not.toContain('projects/*/screenshots/results/')
    })
  })

  it('adds only the missing shared runtime line to an older file', async () => {
    await withTempDir(async (root) => {
      const workspaceDir = join(root, WORKSPACE_DIR_NAME)
      await mkdir(workspaceDir, { recursive: true })
      await writeFile(
        join(workspaceDir, '.gitignore'),
        'custom.txt\n# attest runtime artifacts\nprojects/*/state/\n',
        'utf8',
      )

      await ensureWorkspaceGitignore(workspaceDir)

      const content = await readFile(join(workspaceDir, '.gitignore'), 'utf8')
      expect(content.startsWith('custom.txt\n')).toBe(true)
      expect(content.split(/\r?\n/).map((line) => line.trim())).toContain('node_modules/')
      expect(content.match(/projects\/\*\/state\//g)).toHaveLength(1)
    })
  })

  it('does not append anything twice', async () => {
    await withTempDir(async (root) => {
      const workspaceDir = join(root, WORKSPACE_DIR_NAME)
      await mkdir(workspaceDir, { recursive: true })

      await ensureWorkspaceGitignore(workspaceDir)
      await ensureWorkspaceGitignore(workspaceDir)

      const content = await readFile(join(workspaceDir, '.gitignore'), 'utf8')
      expect(content.match(/^node_modules\/$/gm)).toHaveLength(1)
    })
  })
})

async function writeMarker(dir: string, value: unknown): Promise<void> {
  await writeFile(join(dir, WORKSPACE_FILE_NAME), `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

import { existsSync } from 'node:fs'
import { lstat, mkdir, readFile, readlink, realpath, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ensureWorkspaceRuntime,
  resolvePackageDir,
} from '../src/runtime/project-runtime'
import { withTempDir } from './helpers/temp'

const RUNTIME_PACKAGES = ['e2e', '@e2e-dev/web', 'playwright', 'ai', '@ai-sdk/openai-compatible']

/**
 * A fake tool install: a package root named `attest` with the runtime
 * dependencies inside its own node_modules, like an npm-installed package.
 */
async function makeFakeToolRoot(root: string, flavor = 'a'): Promise<string> {
  const toolRoot = join(root, `tool-${flavor}`)
  for (const name of RUNTIME_PACKAGES) {
    const packageDir = join(toolRoot, 'node_modules', name)
    await mkdir(packageDir, { recursive: true })
    await writeFile(
      join(packageDir, 'package.json'),
      `${JSON.stringify({ name, version: `0.0.0-${flavor}`, main: 'index.js' })}\n`,
    )
    await writeFile(join(packageDir, 'index.js'), `export const flavor = '${flavor}'\n`)
  }
  await writeFile(
    join(toolRoot, 'package.json'),
    `${JSON.stringify({ name: 'attest', type: 'module' })}\n`,
  )
  return toolRoot
}

describe('resolvePackageDir', () => {
  it('finds a dependency package inside the tool root', async () => {
    await withTempDir(async (root) => {
      const toolRoot = await makeFakeToolRoot(root)

      expect(resolvePackageDir('e2e', toolRoot)).toBe(join(toolRoot, 'node_modules', 'e2e'))
      expect(resolvePackageDir('@e2e-dev/web', toolRoot)).toBe(
        join(toolRoot, 'node_modules', '@e2e-dev/web'),
      )
    })
  })

  it('finds a hoisted dependency above the tool root', async () => {
    await withTempDir(async (root) => {
      const toolRoot = join(root, 'tool')
      const hoisted = join(root, 'node_modules', 'e2e')
      await mkdir(hoisted, { recursive: true })
      await writeFile(join(hoisted, 'package.json'), `${JSON.stringify({ name: 'e2e' })}\n`)
      await writeFile(join(hoisted, 'index.js'), 'export {}\n')
      await mkdir(toolRoot, { recursive: true })
      await writeFile(
        join(toolRoot, 'package.json'),
        `${JSON.stringify({ name: 'attest' })}\n`,
      )

      expect(resolvePackageDir('e2e', toolRoot)).toBe(hoisted)
    })
  })

  it('throws when the dependency is missing', async () => {
    await withTempDir(async (root) => {
      const toolRoot = join(root, 'tool')
      await mkdir(toolRoot, { recursive: true })
      await writeFile(
        join(toolRoot, 'package.json'),
        `${JSON.stringify({ name: 'attest' })}\n`,
      )

      expect(() => resolvePackageDir('e2e', toolRoot)).toThrow('e2e')
    })
  })
})

describe('ensureWorkspaceRuntime', () => {
  it('links the tool dependencies once at the workspace root', async () => {
    await withTempDir(async (root) => {
      const workspaceDir = join(root, '.attest')
      const projectDir = join(workspaceDir, 'projects', 'demo')
      await mkdir(projectDir, { recursive: true })
      const toolRoot = await makeFakeToolRoot(root)

      await ensureWorkspaceRuntime(workspaceDir, toolRoot)

      const linked = JSON.parse(
        await readFile(join(workspaceDir, 'node_modules', 'e2e', 'package.json'), 'utf8'),
      )
      expect(linked).toMatchObject({ name: 'e2e' })
      expect(
        JSON.parse(
          await readFile(join(workspaceDir, 'node_modules', 'attest', 'package.json'), 'utf8'),
        ),
      ).toMatchObject({ name: 'attest' })
      expect(existsSync(join(projectDir, 'node_modules'))).toBe(false)
    })
  })

  it('resolves packages from a nested project directory', async () => {
    await withTempDir(async (root) => {
      const workspaceDir = join(root, '.attest')
      const projectDir = join(workspaceDir, 'projects', 'demo')
      await mkdir(projectDir, { recursive: true })
      await writeFile(join(projectDir, 'package.json'), '{"name":"demo"}\n')
      const toolRoot = await makeFakeToolRoot(root, 'nested')

      await ensureWorkspaceRuntime(workspaceDir, toolRoot)

      const resolver = createRequire(join(projectDir, 'package.json'))
      const entry = resolver.resolve('e2e')
      expect(await realpath(entry)).toBe(
        await realpath(join(toolRoot, 'node_modules', 'e2e', 'index.js')),
      )
      expect(await readFile(entry, 'utf8')).toContain("'nested'")
    })
  })

  it('is idempotent and keeps a real package directory', async () => {
    await withTempDir(async (root) => {
      const workspaceDir = join(root, '.attest')
      await mkdir(join(workspaceDir, 'projects'), { recursive: true })
      const toolRoot = await makeFakeToolRoot(root)
      const realE2E = join(workspaceDir, 'node_modules', 'e2e')
      await mkdir(realE2E, { recursive: true })
      await writeFile(join(realE2E, 'package.json'), `${JSON.stringify({ name: 'e2e-local' })}\n`)

      await ensureWorkspaceRuntime(workspaceDir, toolRoot)
      await ensureWorkspaceRuntime(workspaceDir, toolRoot)

      const kept = JSON.parse(await readFile(join(realE2E, 'package.json'), 'utf8'))
      expect(kept).toMatchObject({ name: 'e2e-local' })
    })
  })

  it('relinks a link that points at another tool install', async () => {
    await withTempDir(async (root) => {
      const workspaceDir = join(root, '.attest')
      await mkdir(join(workspaceDir, 'projects'), { recursive: true })
      const first = await makeFakeToolRoot(root, 'first')
      const second = await makeFakeToolRoot(root, 'second')

      await ensureWorkspaceRuntime(workspaceDir, first)
      await ensureWorkspaceRuntime(workspaceDir, second)

      const link = join(workspaceDir, 'node_modules', 'e2e')
      expect(resolve(await readlink(link))).toBe(resolve(join(second, 'node_modules', 'e2e')))
      expect(resolve(await readlink(join(workspaceDir, 'node_modules', 'attest')))).toBe(
        resolve(second),
      )
    })
  })

  it('drops legacy project links but keeps packages the user installed', async () => {
    await withTempDir(async (root) => {
      const workspaceDir = join(root, '.attest')
      const projectDir = join(workspaceDir, 'projects', 'demo')
      const projectModules = join(projectDir, 'node_modules')
      const toolRoot = await makeFakeToolRoot(root)
      await mkdir(join(projectModules, 'zod'), { recursive: true })
      await writeFile(
        join(projectModules, 'zod', 'package.json'),
        `${JSON.stringify({ name: 'zod' })}\n`,
      )
      for (const name of [...RUNTIME_PACKAGES, 'attest']) {
        const link = join(projectModules, name)
        await mkdir(join(link, '..'), { recursive: true })
        const { symlink } = await import('node:fs/promises')
        await symlink(
          name === 'attest' ? toolRoot : join(toolRoot, 'node_modules', name),
          link,
          process.platform === 'win32' ? 'junction' : 'dir',
        )
      }

      await ensureWorkspaceRuntime(workspaceDir, toolRoot)

      await expect(lstat(join(projectModules, 'e2e'))).rejects.toThrow()
      await expect(lstat(join(projectModules, 'attest'))).rejects.toThrow()
      expect(JSON.parse(await readFile(join(projectModules, 'zod', 'package.json'), 'utf8'))).toEqual(
        { name: 'zod' },
      )
      expect(existsSync(join(workspaceDir, 'node_modules', 'e2e'))).toBe(true)
    })
  })

  it('removes a legacy project node_modules once only links were in it', async () => {
    await withTempDir(async (root) => {
      const workspaceDir = join(root, '.attest')
      const projectDir = join(workspaceDir, 'projects', 'demo')
      const projectModules = join(projectDir, 'node_modules')
      const toolRoot = await makeFakeToolRoot(root)
      const { symlink } = await import('node:fs/promises')
      for (const name of [...RUNTIME_PACKAGES, 'attest']) {
        const link = join(projectModules, name)
        await mkdir(join(link, '..'), { recursive: true })
        await symlink(
          name === 'attest' ? toolRoot : join(toolRoot, 'node_modules', name),
          link,
          process.platform === 'win32' ? 'junction' : 'dir',
        )
      }

      await ensureWorkspaceRuntime(workspaceDir, toolRoot)

      expect(existsSync(projectModules)).toBe(false)
    })
  })
})

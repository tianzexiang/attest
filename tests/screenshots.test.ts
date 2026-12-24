import { existsSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  collectRunScreenshots,
  ensureScreenshotDirs,
  prepareScreenshotPath,
  projectScreenshotDirs,
  resolveScreenshotPath,
} from '../src/screenshots'
import { withTempDir } from './helpers/temp'

describe('screenshots', () => {
  it('resolves tmp and categorized result paths inside the project directory', async () => {
    await withTempDir(async (root) => {
      const dirs = projectScreenshotDirs(root)
      expect(dirs).toEqual({
        root: join(root, 'screenshots'),
        tmp: join(root, 'screenshots', 'tmp'),
        results: join(root, 'screenshots', 'results'),
      })

      expect(resolveScreenshotPath(root, { kind: 'tmp', name: 'debug-panel' })).toBe(
        join(root, 'screenshots', 'tmp', 'debug-panel.png'),
      )
      expect(
        resolveScreenshotPath(root, {
          kind: 'result',
          category: 'cases/TC-001',
          name: 'panel-open.png',
        }),
      ).toBe(join(root, 'screenshots', 'results', 'cases', 'TC-001', 'panel-open.png'))
      expect(resolveScreenshotPath(root, { kind: 'result', name: 'overview' })).toBe(
        join(root, 'screenshots', 'results', 'general', 'overview.png'),
      )
    })
  })

  it('sanitizes traversal segments and prepares directories on disk', async () => {
    await withTempDir(async (root) => {
      await ensureScreenshotDirs(root)
      expect((await stat(join(root, 'screenshots', 'tmp'))).isDirectory()).toBe(true)
      expect((await stat(join(root, 'screenshots', 'results'))).isDirectory()).toBe(true)

      const target = await prepareScreenshotPath(root, {
        kind: 'result',
        category: '../evil/cards',
        name: '../../card 01',
      })
      expect(target.startsWith(join(root, 'screenshots', 'results'))).toBe(true)
      expect(target).toBe(join(root, 'screenshots', 'results', 'evil', 'cards', 'card-01.png'))
      expect(existsSync(join(root, 'screenshots', 'results', 'evil', 'cards'))).toBe(true)
    })
  })

  it('collects and categorizes passed, suite, and failure screenshots from report.json', async () => {
    await withTempDir(async (root) => {
      const e2eResultsDir = join(root, 'reports', 'run-1', 'e2e', 'results')
      const passShot = join(e2eResultsDir, 'tc-001-open-abc', 'attempt-1', 'screenshots', '001-opened.png')
      const suiteShot = join(e2eResultsDir, 'smoke-check-def', 'attempt-1', 'screenshots', '001-ready.png')
      const failShot = join(e2eResultsDir, 'tc-002-save-ghi', 'attempt-1', 'screenshots', '001-failure.png')
      const manualCard = join(root, 'screenshots', 'results', 'cards', 'TC-001-card.png')

      for (const file of [passShot, suiteShot, failShot, manualCard]) {
        await mkdir(join(file, '..'), { recursive: true })
        await writeFile(file, `img:${file}`)
      }

      const reportRaw = JSON.stringify({
        run: {
          summary: { selected: 3, passed: 2, failed: 1 },
          results: [
            {
              selected: true,
              status: 'passed',
              titlePath: ['TC-001 open workspace'],
              file: 'tests/entry.e2e.ts',
              attempts: [
                {
                  artifacts: [
                    {
                      kind: 'screenshot',
                      path: 'tc-001-open-abc/attempt-1/screenshots/001-opened.png',
                    },
                  ],
                },
              ],
            },
            {
              selected: true,
              status: 'passed',
              titlePath: ['renders main toolbar'],
              file: 'tests/toolbar.e2e.ts',
              attempts: [
                {
                  artifacts: [
                    {
                      kind: 'screenshot',
                      path: 'smoke-check-def/attempt-1/screenshots/001-ready.png',
                    },
                  ],
                },
              ],
            },
            {
              selected: true,
              status: 'failed',
              titlePath: ['TC-002 save item'],
              file: 'tests/save.e2e.ts',
              attempts: [
                {
                  error: { message: 'timeout' },
                  artifacts: [
                    {
                      kind: 'screenshot',
                      path: 'tc-002-save-ghi/attempt-1/screenshots/001-failure.png',
                    },
                  ],
                },
              ],
            },
          ],
        },
      })

      const collected = await collectRunScreenshots({
        projectDir: root,
        e2eResultsDir,
        reportRaw,
      })

      expect(collected.tmpDir).toBe(join(root, 'screenshots', 'tmp'))
      expect(collected.resultsDir).toBe(join(root, 'screenshots', 'results'))
      expect(collected.files).toHaveLength(3)

      const caseTarget = join(root, 'screenshots', 'results', 'cases', 'TC-001', '001-opened.png')
      const suiteTarget = join(
        root,
        'screenshots',
        'results',
        'suites',
        'toolbar',
        'renders-main-toolbar',
        '001-ready.png',
      )
      const failTarget = join(root, 'screenshots', 'results', 'failures', 'TC-002', '001-failure.png')

      expect(await readFile(caseTarget, 'utf8')).toBe(`img:${passShot}`)
      expect(await readFile(suiteTarget, 'utf8')).toBe(`img:${suiteShot}`)
      expect(await readFile(failTarget, 'utf8')).toBe(`img:${failShot}`)
      // Preserves existing custom category files inside screenshots/results/
      expect(existsSync(manualCard)).toBe(true)
    })
  })
})

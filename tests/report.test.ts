import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { fileExists } from '../src/core/fs'
import { createReport, latestReport } from '../src/report/report'
import type { RunSummary } from '../src/types'
import { withTempDir } from './helpers/temp'

function makeSummary(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    ok: false,
    code: 'TESTS_FAILED',
    project: 'kdocs',
    env: 'test',
    report: '',
    summary: '',
    passed: 1,
    failed: 1,
    failures: [
      {
        caseId: 'CASE-001',
        title: 'login fails',
        error: 'expected <button> got none',
      },
    ],
    ...overrides,
  }
}

describe('createReport', () => {
  it('writes meta.json, summary.md and index.html into the run directory', async () => {
    await withTempDir(async (root) => {
      const runDir = join(root, 'reports', '2026-01-01T00-00-00-000Z')
      const created = await createReport({
        runDir,
        summary: makeSummary(),
        meta: { tool: 'attest', project: 'kdocs' },
      })

      expect(created.report).toBe(join(runDir, 'index.html'))
      expect(created.summary).toBe(join(runDir, 'summary.md'))
      expect(await fileExists(created.report)).toBe(true)
      expect(await fileExists(created.summary)).toBe(true)
      expect(await fileExists(join(runDir, 'meta.json'))).toBe(true)

      const meta = JSON.parse(await readFile(join(runDir, 'meta.json'), 'utf8'))
      expect(meta).toEqual({ tool: 'attest', project: 'kdocs' })
    })
  })

  it('renders the outcome and failures in summary.md and index.html', async () => {
    await withTempDir(async (root) => {
      const runDir = join(root, 'reports', 'run-1')
      const created = await createReport({
        runDir,
        summary: makeSummary(),
        meta: {},
      })

      const markdown = await readFile(created.summary, 'utf8')
      expect(markdown).toContain('# attest report')
      expect(markdown).toContain('Status: FAILED')
      expect(markdown).toContain('Passed: 1')
      expect(markdown).toContain('Failed: 1')
      expect(markdown).toContain('login fails')
      expect(markdown).toContain('expected <button> got none')

      const html = await readFile(created.report, 'utf8')
      expect(html).toContain('FAILED')
      expect(html).toContain('login fails')
      expect(html).toContain('expected &lt;button&gt; got none')
      expect(html).not.toContain('expected <button> got none')
    })
  })

  it('renders a passing run without a failures section body', async () => {
    await withTempDir(async (root) => {
      const runDir = join(root, 'reports', 'run-1')
      const created = await createReport({
        runDir,
        summary: makeSummary({ ok: true, code: 'TESTS_COMPLETED', passed: 3, failed: 0, failures: [] }),
        meta: {},
      })

      const markdown = await readFile(created.summary, 'utf8')
      expect(markdown).toContain('Status: PASSED')
      expect(markdown).toContain('Passed: 3')
      expect(markdown).toContain('Failed: 0')
      expect(markdown).toContain('No failures.')

      const html = await readFile(created.report, 'utf8')
      expect(html).toContain('PASSED')
      expect(html).toContain('No failures.')
    })
  })

  it('lists organized result screenshots in summary.md and index.html', async () => {
    await withTempDir(async (root) => {
      const runDir = join(root, 'reports', 'run-shots')
      const resultShot = join(root, 'screenshots', 'results', 'cases', 'CASE-002', '001-open.png')
      const failureShot = join(root, 'screenshots', 'results', 'failures', 'CASE-001', '001-failure.png')
      const created = await createReport({
        runDir,
        summary: makeSummary({
          failures: [
            {
              caseId: 'CASE-001',
              title: 'login fails',
              error: 'expected <button> got none',
              screenshot: join(runDir, 'e2e', 'results', 'case-001', '001-failure.png'),
              evidenceScreenshot: failureShot,
            },
          ],
          screenshots: {
            tmpDir: join(root, 'screenshots', 'tmp'),
            resultsDir: join(root, 'screenshots', 'results'),
            files: [
              {
                kind: 'case',
                category: 'cases/CASE-002',
                caseId: 'CASE-002',
                title: 'CASE-002 opens panel',
                path: resultShot,
                sourcePath: join(runDir, 'e2e', 'results', 'case-002', '001-open.png'),
              },
              {
                kind: 'failure',
                category: 'failures/CASE-001',
                caseId: 'CASE-001',
                title: 'CASE-001 login fails',
                path: failureShot,
                sourcePath: join(runDir, 'e2e', 'results', 'case-001', '001-failure.png'),
              },
            ],
          },
        }),
        meta: {},
      })

      const markdown = await readFile(created.summary, 'utf8')
      expect(markdown).toContain('## Screenshots')
      expect(markdown).toContain(resultShot)
      expect(markdown).toContain(`Evidence Screenshot: ${failureShot}`)

      const html = await readFile(created.report, 'utf8')
      expect(html).toContain('Screenshots')
      expect(html).toContain('cases/CASE-002')
    })
  })
})

describe('latestReport', () => {
  it('returns null when the project has no reports', async () => {
    await withTempDir(async (root) => {
      expect(await latestReport(root)).toBeNull()
      await mkdir(join(root, 'reports'), { recursive: true })
      expect(await latestReport(root)).toBeNull()
    })
  })

  it('returns the newest report directory that contains index.html', async () => {
    await withTempDir(async (root) => {
      const older = join(root, 'reports', '2026-01-01T00-00-00-000Z')
      const newer = join(root, 'reports', '2026-02-01T00-00-00-000Z')
      const newestWithoutIndex = join(root, 'reports', '2026-03-01T00-00-00-000Z')

      await createReport({ runDir: older, summary: makeSummary(), meta: {} })
      await createReport({ runDir: newer, summary: makeSummary({ ok: true }), meta: {} })
      await mkdir(join(root, 'logs'), { recursive: true })
      const log = join(root, 'logs', '2026-02-01T00-00-00-000Z.log')
      await writeFile(log, 'log\n')
      await mkdir(newestWithoutIndex, { recursive: true })

      const latest = await latestReport(root)
      expect(latest).not.toBeNull()
      expect(latest?.report).toBe(join(newer, 'index.html'))
      expect(latest?.summary).toBe(join(newer, 'summary.md'))
      expect(latest?.log).toBe(log)
    })
  })
})

import { copyFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import { ensureDir, fileExists } from './core/fs'
import { AttestError } from './core/result'
import type { CollectedScreenshot, RunScreenshots } from './types'

export const SCREENSHOT_DIR_NAME = 'screenshots'
export const SCREENSHOT_TMP_DIR = 'tmp'
export const SCREENSHOT_RESULTS_DIR = 'results'

export interface ProjectScreenshotDirs {
  root: string
  tmp: string
  results: string
}

export interface ScreenshotTargetOptions {
  kind: 'tmp' | 'result'
  name: string
  category?: string
}

export interface CollectRunScreenshotsOptions {
  projectDir: string
  e2eResultsDir: string
  reportRaw: string | null
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isFailedStatus(value: unknown): boolean {
  return value === 'failed' || value === 'timed-out' || value === 'interrupted'
}

/** Case ids lead test titles: `EXAMPLE-001 page opens`. */
export function caseIdFromTitle(title: string): string | undefined {
  const match = /^([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+)\b/.exec(title)
  return match?.[1]
}

export function projectScreenshotDirs(projectDir: string): ProjectScreenshotDirs {
  const root = join(projectDir, SCREENSHOT_DIR_NAME)
  return {
    root,
    tmp: join(root, SCREENSHOT_TMP_DIR),
    results: join(root, SCREENSHOT_RESULTS_DIR),
  }
}

export async function ensureScreenshotDirs(projectDir: string): Promise<ProjectScreenshotDirs> {
  const dirs = projectScreenshotDirs(projectDir)
  await ensureDir(dirs.root)
  await ensureDir(dirs.tmp)
  await ensureDir(dirs.results)
  return dirs
}

function sanitizeSegment(raw: string, maxLength = 80): string {
  const cleaned = raw
    .trim()
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^\.+|\.+$/g, '')
  if (!cleaned || cleaned === '.' || cleaned === '..') return ''
  return cleaned.slice(0, maxLength)
}

function sanitizeCategorySegments(category: string | undefined): string[] {
  if (!category) return []
  return category
    .split(/[\\/]+/)
    .map((part) => sanitizeSegment(part))
    .filter((part) => part.length > 0)
}

function sanitizeScreenshotFileName(name: string): string {
  const trimmed = name.trim().replace(/^.*[\\/]/, '')
  const rawExt = extname(trimmed)
  const rawBase = rawExt ? trimmed.slice(0, -rawExt.length) : trimmed
  const safeBase = sanitizeSegment(rawBase, 100)
  if (!safeBase) {
    throw new AttestError('INVALID_CONFIG', `invalid screenshot name: "${name}"`)
  }
  const extClean = sanitizeSegment(rawExt.replace(/^\./, ''), 10).toLowerCase()
  return `${safeBase}.${extClean || 'png'}`
}

function suiteSlugFromFile(file: unknown): string {
  if (typeof file !== 'string' || !file.trim()) return 'suite'
  const base = basename(file).replace(/\.(?:e2e\.)?[cm]?[jt]sx?$/i, '')
  return sanitizeSegment(base, 48) || 'suite'
}

export function resolveScreenshotPath(
  projectDir: string,
  options: ScreenshotTargetOptions,
): string {
  const dirs = projectScreenshotDirs(projectDir)
  const baseDir = options.kind === 'tmp' ? dirs.tmp : dirs.results
  const categoryParts = sanitizeCategorySegments(options.category)
  const effectiveCategory =
    options.kind === 'result' && categoryParts.length === 0 ? ['general'] : categoryParts
  const fileName = sanitizeScreenshotFileName(options.name)
  const target = join(baseDir, ...effectiveCategory, fileName)

  const resolvedBase = resolve(baseDir)
  const resolvedTarget = resolve(target)
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(`${resolvedBase}${sep}`)) {
    throw new AttestError('INVALID_CONFIG', `screenshot path escapes ${options.kind} directory`)
  }
  return target
}

export async function prepareScreenshotPath(
  projectDir: string,
  options: ScreenshotTargetOptions,
): Promise<string> {
  await ensureScreenshotDirs(projectDir)
  const target = resolveScreenshotPath(projectDir, options)
  await ensureDir(dirname(target))
  return target
}

function categoryForAttempt(
  failedAttempt: boolean,
  caseId: string | undefined,
  suiteSlug: string,
  testSlug: string,
): { kind: CollectedScreenshot['kind']; categoryParts: string[] } {
  if (failedAttempt) {
    if (caseId) {
      return { kind: 'failure', categoryParts: ['failures', sanitizeSegment(caseId) || 'case'] }
    }
    return { kind: 'failure', categoryParts: ['failures', suiteSlug, testSlug] }
  }
  if (caseId) {
    return { kind: 'case', categoryParts: ['cases', sanitizeSegment(caseId) || 'case'] }
  }
  return { kind: 'suite', categoryParts: ['suites', suiteSlug, testSlug] }
}

export async function collectRunScreenshots(
  options: CollectRunScreenshotsOptions,
): Promise<RunScreenshots> {
  const dirs = await ensureScreenshotDirs(options.projectDir)
  const empty: RunScreenshots = { tmpDir: dirs.tmp, resultsDir: dirs.results, files: [] }
  if (!options.reportRaw) return empty

  let value: unknown
  try {
    value = JSON.parse(options.reportRaw)
  } catch {
    return empty
  }
  if (!isRecord(value) || !isRecord(value.run) || !Array.isArray(value.run.results)) {
    return empty
  }

  const files: CollectedScreenshot[] = []

  for (const result of value.run.results) {
    if (!isRecord(result) || result.selected === false || !Array.isArray(result.attempts)) {
      continue
    }
    const titlePath = Array.isArray(result.titlePath)
      ? result.titlePath.filter((part): part is string => typeof part === 'string')
      : []
    const fallbackTitle = typeof result.file === 'string' ? result.file : 'test'
    const title = titlePath.join(' › ') || fallbackTitle
    const caseId = caseIdFromTitle(title)
    const suiteSlug = suiteSlugFromFile(result.file)
    const testSlug = sanitizeSegment(title, 64) || sanitizeSegment(String(result.id ?? ''), 16) || 'test'
    const multipleAttempts = result.attempts.length > 1

    for (let attemptIdx = 0; attemptIdx < result.attempts.length; attemptIdx++) {
      const attempt = result.attempts[attemptIdx]
      if (!isRecord(attempt) || !Array.isArray(attempt.artifacts)) continue

      const failedAttempt =
        isRecord(attempt.error) ||
        (isFailedStatus(result.status) && attemptIdx === result.attempts.length - 1)
      const { kind, categoryParts } = categoryForAttempt(failedAttempt, caseId, suiteSlug, testSlug)
      const category = categoryParts.join('/')

      for (const artifact of attempt.artifacts) {
        if (!isRecord(artifact) || artifact.kind !== 'screenshot' || typeof artifact.path !== 'string') {
          continue
        }
        const sourcePath = join(options.e2eResultsDir, artifact.path)
        if (!(await fileExists(sourcePath))) continue

        const rawName = basename(artifact.path) || 'screenshot.png'
        const prefixedName = multipleAttempts ? `attempt-${attemptIdx + 1}-${rawName}` : rawName
        const targetPath = resolveScreenshotPath(options.projectDir, {
          kind: 'result',
          category,
          name: prefixedName,
        })
        await ensureDir(dirname(targetPath))
        await copyFile(sourcePath, targetPath)
        files.push({
          kind,
          category,
          ...(caseId ? { caseId } : {}),
          title,
          path: targetPath,
          sourcePath,
        })
      }
    }
  }

  return {
    tmpDir: dirs.tmp,
    resultsDir: dirs.results,
    files,
  }
}

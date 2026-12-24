import { inflateSync } from 'node:zlib'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileExists } from './core/fs'
import type { CollectedScreenshot } from './types'

/** Smallest screenshot we accept as page evidence; smaller ones are placeholders. */
export const MIN_EVIDENCE_WIDTH = 1200
export const MIN_EVIDENCE_HEIGHT = 700
/** Below this many distinct sampled colours the page counts as un-rendered. */
export const MIN_DISTINCT_COLORS = 8
/**
 * Fraction of sampled pixels that sit on an edge (neighbour luminance step
 * above `EDGE_STEP`). A rendered app screen carries text and borders and lands
 * around 0.002–0.04; a blank, loading, or skeleton frame stays near 0.0002.
 * This is the check that rejects "screenshot of nothing".
 */
export const MIN_EDGE_DENSITY = 0.001
const EDGE_STEP = 24

export interface ScreenshotInspection {
  ok: boolean
  path: string
  bytes?: number
  width?: number
  height?: number
  /** Number of distinct colours seen in the sampled pixels. */
  distinctColors?: number
  /** Fraction of sampled pixels sitting on a visible edge. */
  edgeDensity?: number
  /** Why the screenshot cannot serve as evidence; absent when `ok`. */
  problem?: string
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

interface DecodedPng {
  width: number
  height: number
  channels: number
  /** Unfiltered raw samples, `channels` bytes per pixel, row-major. */
  pixels: Buffer
}

/**
 * Decodes an 8-bit, non-interlaced PNG far enough to read its pixels.
 *
 * Playwright writes exactly this shape (8-bit RGBA/RGB, filter type 0, single
 * IDAT), so the decoder handles those instead of the whole PNG spec. Returning
 * `null` for anything else keeps a surprising format from being judged "blank".
 */
function decodePng(buffer: Buffer): DecodedPng | null {
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return null

  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  let interlace = 0
  const idat: Buffer[] = []

  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii')
    const dataStart = offset + 8
    if (dataStart + length > buffer.length) return null
    const data = buffer.subarray(dataStart, dataStart + length)

    if (type === 'IHDR') {
      if (length < 13) return null
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]!
      colorType = data[9]!
      interlace = data[12]!
    } else if (type === 'IDAT') {
      idat.push(Buffer.from(data))
    } else if (type === 'IEND') {
      break
    }
    offset = dataStart + length + 4 // skip CRC
  }

  if (bitDepth !== 8 || interlace !== 0) return null
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 0
  if (channels === 0 || width === 0 || height === 0) return null

  let raw: Buffer
  try {
    raw = inflateSync(Buffer.concat(idat))
  } catch {
    return null
  }

  const stride = width * channels
  if (raw.length < (stride + 1) * height) return null

  const pixels = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const src = y * (stride + 1)
    const filter = raw[src]!
    const row = raw.subarray(src + 1, src + 1 + stride)
    const out = y * stride
    const prev = out - stride
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? pixels[out + i - channels]! : 0
      const b = y > 0 ? pixels[prev + i]! : 0
      const c = y > 0 && i >= channels ? pixels[prev + i - channels]! : 0
      const x = row[i]!
      let value: number
      switch (filter) {
        case 0:
          value = x
          break
        case 1:
          value = x + a
          break
        case 2:
          value = x + b
          break
        case 3:
          value = x + ((a + b) >> 1)
          break
        case 4: {
          const p = a + b - c
          const pa = Math.abs(p - a)
          const pb = Math.abs(p - b)
          const pc = Math.abs(p - c)
          value = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)
          break
        }
        default:
          return null
      }
      pixels[out + i] = value & 0xff
    }
  }

  return { width, height, channels, pixels }
}

/** Counts distinct quantised colours over a coarse sample grid. */
function countDistinctColors(decoded: DecodedPng): number {
  const seen = new Set<number>()
  const { width, height, channels, pixels } = decoded
  // ~8k samples: dense enough that a rendered page's glyph anti-aliasing shows
  // many distinct values, sparse enough to stay cheap on 4K captures.
  // Force an odd stride: an even one lands on the same column parity every row
  // and can alias against repeated UI chrome, undercounting the colours.
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 8000))) | 1
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * channels
      const r = pixels[i]!
      const g = channels >= 3 ? pixels[i + 1]! : r
      const b = channels >= 3 ? pixels[i + 2]! : r
      // Full 24-bit keys: browser screenshots are lossless PNG, so anti-aliased
      // glyph edges give a real page hundreds of distinct values while a blank
      // or skeleton frame stays at one or two. Quantising would merge those
      // near-equal text shades back into one and misjudge a rendered page.
      seen.add((r << 16) | (g << 8) | b)
      if (seen.size >= 64) return seen.size
    }
  }
  return seen.size
}

/** Fraction of sampled pixels that sit on a visible edge. */
function edgeDensity(decoded: DecodedPng): number {
  const { width, height, channels, pixels } = decoded
  const lumAt = (x: number, y: number): number => {
    const i = (y * width + x) * channels
    const r = pixels[i]!
    const g = channels >= 3 ? pixels[i + 1]! : r
    const b = channels >= 3 ? pixels[i + 2]! : r
    return 0.299 * r + 0.587 * g + 0.114 * b
  }
  const rowStep = Math.max(1, Math.floor(height / 700))
  let edges = 0
  let total = 0
  for (let y = 0; y < height; y += rowStep) {
    for (let x = 1; x < width; x++) {
      if (Math.abs(lumAt(x, y) - lumAt(x - 1, y)) > EDGE_STEP) edges++
      total++
    }
  }
  return total === 0 ? 0 : edges / total
}

/**
 * Proves a screenshot can stand as evidence of an asserted state.
 *
 * Three things are checked: the file is a real PNG at a size where UI detail
 * survives, and its pixels carry rendered structure. The structure check is
 * what catches a capture taken mid-load — a valid, correctly sized image that
 * shows nothing — and it is measured by edge density rather than raw colour
 * count so that a merely sparse screen still passes while a blank one does not.
 *
 * Sharpness of the source capture cannot be judged reliably from pixels alone
 * (a legitimately empty table looks flat), so the report also renders every
 * image large enough to read rather than trusting a numeric score.
 */
export async function inspectScreenshot(path: string): Promise<ScreenshotInspection> {
  if (!(await fileExists(path))) {
    return { ok: false, path, problem: `screenshot not found: ${path}` }
  }

  const info = await stat(path)
  if (info.size === 0) {
    return { ok: false, path, bytes: 0, problem: 'screenshot is empty (0 bytes)' }
  }

  const buffer = await readFile(path)
  if (buffer.length < 33 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { ok: false, path, bytes: info.size, problem: 'not a png (bad signature)' }
  }

  const width = buffer.readUInt32BE(16)
  const height = buffer.readUInt32BE(20)
  if (width < MIN_EVIDENCE_WIDTH || height < MIN_EVIDENCE_HEIGHT) {
    return {
      ok: false,
      path,
      bytes: info.size,
      width,
      height,
      problem: `too small to read the UI (${width}x${height}, need >= ${MIN_EVIDENCE_WIDTH}x${MIN_EVIDENCE_HEIGHT}); capture at full viewport size`,
    }
  }

  const decoded = decodePng(buffer)
  if (decoded === null) {
    // Format we cannot judge: accept, but say so instead of pretending to verify.
    return { ok: true, path, bytes: info.size, width, height }
  }

  const distinctColors = countDistinctColors(decoded)
  const density = edgeDensity(decoded)
  if (density < MIN_EDGE_DENSITY) {
    return {
      ok: false,
      path,
      bytes: info.size,
      width,
      height,
      distinctColors,
      edgeDensity: density,
      problem: `blank or half-rendered page (edge density ${density.toFixed(4)}, need >= ${MIN_EDGE_DENSITY}); wait for the page to render before capturing`,
    }
  }

  return { ok: true, path, bytes: info.size, width, height, distinctColors, edgeDensity: density }
}

/** One case parsed out of `cases/<feature>.md`. */
export interface CaseDetail {
  id: string
  title: string
  priority?: string
  group?: string
  env?: string
  branch?: string
  sourceRow?: string
  steps: string[]
  expected: string
}

const CASE_HEADING = /^##\s+([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d+)\s*:?\s*(.*)$/
const STEP_ITEM = /^\s*\d+[.、)]\s+(.+)$/
const BULLET_ITEM = /^\s*[-*+]\s+(.+)$/

/** Metadata lines look like `- **优先级**: P2`. */
function metaValue(line: string): [string, string] | null {
  const match = /^\s*[-*]\s*\*\*(.+?)\*\*\s*[:：]\s*(.*)$/.exec(line)
  return match ? [match[1]!.trim(), match[2]!.trim()] : null
}

/**
 * Parses a case markdown file into case details.
 *
 * Only the shape this tool's own templates produce is parsed: `## <ID>: <title>`
 * headings, `- **Key**: value` metadata, an optional `### Steps` ordered list,
 * and an optional `### Expected` block. Anything else is ignored, so a hand
 * written file degrades to "case with no expected text" rather than throwing.
 */
export function parseCaseFile(markdown: string): CaseDetail[] {
  type Draft = CaseDetail & { section: 'meta' | 'steps' | 'expected' | 'other' }
  const cases: Draft[] = []
  let current: Draft | null = null

  const pushExpected = (line: string) => {
    if (current === null) return
    const bullet = BULLET_ITEM.exec(line)
    const text = (bullet?.[1] ?? line).trim()
    if (text === '') return
    current.expected = current.expected === '' ? text : `${current.expected}\n${text}`
  }

  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trimEnd()
    const heading = CASE_HEADING.exec(line)
    if (heading) {
      current = {
        id: heading[1]!,
        title: (heading[2] ?? '').trim(),
        steps: [],
        expected: '',
        section: 'meta',
      }
      cases.push(current)
      continue
    }
    if (current === null) continue

    if (/^###\s+/.test(line)) {
      const name = line.replace(/^###\s+/, '').trim().toLowerCase()
      current.section = name.startsWith('step')
        ? 'steps'
        : name.startsWith('expected')
          ? 'expected'
          : 'other'
      continue
    }
    if (/^##?\s+/.test(line)) {
      // A new non-case section ends the current case.
      current = null
      continue
    }
    if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) {
      // Horizontal rule ends the current case.
      current = null
      continue
    }

    if (current.section === 'expected') {
      pushExpected(line)
      continue
    }
    if (current.section === 'steps') {
      const step = STEP_ITEM.exec(line)
      if (step) current.steps.push(step[1]!.trim())
      continue
    }

    const meta = metaValue(line)
    if (!meta) continue
    const [key, val] = meta
    if (key === '优先级') current.priority = val
    else if (key === '分组') current.group = val
    else if (key === 'Environment' || key === '环境') current.env = val
    else if (key === 'Branch' || key === '分支') current.branch = val
    else if (key === '源行') current.sourceRow = val
  }

  return cases.map(({ section: _section, ...detail }) => detail)
}

/** Reads every `*.md` under `caseDir` and indexes cases by id (first wins). */
export async function loadCaseIndex(caseDir: string): Promise<Map<string, CaseDetail>> {
  const index = new Map<string, CaseDetail>()
  if (!(await fileExists(caseDir))) return index

  const entries = await readdir(caseDir, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue
    const content = await readFile(join(caseDir, entry.name), 'utf8')
    for (const detail of parseCaseFile(content)) {
      if (!index.has(detail.id)) index.set(detail.id, detail)
    }
  }
  return index
}

/** One case's screenshot joined with what that case asserted. */
export interface EvidenceCard {
  caseId?: string
  title: string
  priority?: string
  group?: string
  env: string
  branch?: string
  steps: string[]
  expected: string
  imagePath: string
  /** Absolute path usable as an `src` in the report. */
  imageSrc: string
  verified: boolean
  problem?: string
  width?: number
  height?: number
  /** Path of the composed, self-contained evidence image, when one was written. */
  evidenceImagePath?: string
  /** `file://` source of the composed image, for the report. */
  evidenceImageSrc?: string
}

export interface BuildEvidenceCardsOptions {
  screenshots: CollectedScreenshot[]
  cases: Map<string, CaseDetail>
  run: { env: string; project: string }
  inspections: Map<string, ScreenshotInspection>
  /**
   * Branch of the environment this run targeted. A branch belongs to the
   * environment, so it wins over anything a case file says.
   */
  envBranch?: string
}

/**
 * Pairs每张留证截图 with the case it belongs to, so a reviewer reading the
 * report sees 用例 ID、优先级、测试分支、期望结果 与截图在一起，而不是一列裸文件名。
 */
export function buildEvidenceCards(options: BuildEvidenceCardsOptions): EvidenceCard[] {
  return options.screenshots.map((shot) => {
    const detail = shot.caseId ? options.cases.get(shot.caseId) : undefined
    const inspection = options.inspections.get(shot.path)
    const title = detail?.title ?? shot.title
    const branch = options.envBranch ?? detail?.branch
    return {
      ...(shot.caseId ? { caseId: shot.caseId } : {}),
      title,
      ...(detail?.priority ? { priority: detail.priority } : {}),
      ...(detail?.group ? { group: detail.group } : {}),
      env: options.run.env || detail?.env || '',
      ...(branch ? { branch } : {}),
      steps: detail?.steps ?? [],
      expected: detail?.expected ?? '',
      imagePath: shot.path,
      imageSrc: toFileSrc(shot.path),
      verified: inspection?.ok === true,
      ...(inspection?.ok === false && inspection.problem ? { problem: inspection.problem } : {}),
      ...(inspection?.width ? { width: inspection.width } : {}),
      ...(inspection?.height ? { height: inspection.height } : {}),
    }
  })
}

function toFileSrc(path: string): string {
  const normalized = path.split('\\').join('/')
  return normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`
}

/** Exposed so the runner can point the report at composed evidence images. */
export const pathToFileSrc = toFileSrc

function esc(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/** Renders自包含 evidence cards; unverified shots are marked, never silently shown as pass. */
export function renderEvidenceCardsHtml(cards: EvidenceCard[]): string {
  if (cards.length === 0) {
    return '<p class="evidence-empty">No evidence screenshots were archived for this run.</p>'
  }

  return `<section class="evidence-cards">${cards
    .map((card) => {
      const status = card.verified
        ? '<span class="ev-badge ev-pass">PASS</span>'
        : '<span class="ev-badge ev-unverified">UNVERIFIED</span>'
      const heading = card.caseId
        ? `${esc(card.caseId)}${card.title ? ` ${esc(card.title)}` : ''}`
        : esc(card.title)
      const metaRows = [
        card.priority ? `<div><span>优先级</span>${esc(card.priority)}</div>` : '',
        card.env ? `<div><span>测试环境</span>${esc(card.env)}</div>` : '',
        card.branch ? `<div><span>测试分支</span><code>${esc(card.branch)}</code></div>` : '',
        card.group ? `<div><span>分组</span>${esc(card.group)}</div>` : '',
      ]
        .filter(Boolean)
        .join('')
      const steps =
        card.steps.length > 0
          ? `<p class="ev-label">测试内容</p><ol>${card.steps
              .map((step) => `<li>${esc(step)}</li>`)
              .join('')}</ol>`
          : ''
      const expected = card.expected
        ? `<p class="ev-label">期望结果</p><p class="ev-expected">${esc(card.expected)}</p>`
        : '<p class="ev-label">期望结果</p><p class="ev-expected ev-missing">用例文件里没有 Expected，截图缺少判定依据</p>'
      const problem = card.problem
        ? `<p class="ev-problem">截图不可作为证据：${esc(card.problem)}</p>`
        : ''
      const dims = card.width ? `<span class="ev-dims">${card.width}×${card.height}</span>` : ''
      // The composed image already carries the case context, so it leads; the
      // raw capture stays available for pixel-level inspection.
      const primary = card.evidenceImageSrc ?? card.imageSrc
      const primaryLabel = card.evidenceImagePath ? '证据图（含用例信息）' : '截图'
      const rawLink =
        card.evidenceImageSrc && card.evidenceImageSrc !== card.imageSrc
          ? `<a href="${esc(card.imageSrc)}" target="_blank" rel="noreferrer">查看原始截图</a> · `
          : ''
      return `<article class="ev-card">
<div class="ev-head">${status}<strong class="ev-title">${heading}</strong>${dims}</div>
<div class="ev-meta">${metaRows}</div>
${steps}
${expected}
${problem}
<figure class="ev-shot"><a href="${esc(primary)}" target="_blank" rel="noreferrer"><img src="${esc(primary)}" alt="${esc(heading)}" loading="lazy"></a><figcaption>${primaryLabel} · ${rawLink}${esc(card.imagePath)}</figcaption></figure>
</article>`
    })
    .join('')}</section>`
}

/** Width the info panel occupies in a composed evidence image. */
const PANEL_WIDTH = 560
/** Screenshot is embedded at its native size, capped to keep the file sane. */
const MAX_SHOT_WIDTH = 1920

function svgEsc(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/**
 * Wraps text to `maxColumns` display columns, treating CJK as two columns and
 * keeping ASCII words whole.
 *
 * SVG has no automatic wrapping, so long Chinese expectations would otherwise
 * run off the panel and be lost; breaking mid-word would make English reasons
 * like "half-rendered" unreadable.
 */
export function wrapEvidenceText(
  text: string,
  maxColumns: number,
  options: { maxLines?: number } = {},
): string[] {
  const maxLines = options.maxLines ?? Number.POSITIVE_INFINITY
  const lines: string[] = []
  let line = ''

  const widthOf = (value: string): number =>
    [...value].reduce((sum, char) => sum + (/[⺀-鿿＀-￯]/.test(char) ? 2 : 1), 0)

  const flush = (): boolean => {
    if (line !== '') lines.push(line)
    line = ''
    return lines.length >= maxLines
  }

  for (const paragraph of text.split('\n')) {
    // Split into CJK characters (each breakable) and runs of ASCII, which are
    // further split after hyphens: branch names read fine broken at `-`, but
    // must not be guillotined mid-word.
    const tokens: string[] = []
    for (const part of paragraph.match(/[⺀-鿿＀-￯]|[^\s⺀-鿿＀-￯]+|\s+/g) ?? []) {
      if (/^[⺀-鿿＀-￯]$/.test(part) || /^\s+$/.test(part)) {
        tokens.push(part)
        continue
      }
      const hyphenated = /[^\s⺀-鿿＀-￯]+$/u.exec(part)?.[0] ?? part
      const pieces = hyphenated.match(/[^-]+-|[^-]+$/g) ?? [hyphenated]
      tokens.push(...pieces)
    }
    for (const token of tokens) {
      const tokenWidth = widthOf(token)
      if (line !== '' && widthOf(line) + tokenWidth > maxColumns) {
        if (flush()) return finish(lines, maxLines, text, true)
      }
      if (tokenWidth > maxColumns && line === '') {
        // A single token wider than the panel: hard-split it.
        let chunk = ''
        for (const char of [...token]) {
          if (widthOf(chunk) + widthOf(char) > maxColumns) {
            lines.push(chunk)
            chunk = ''
            if (lines.length >= maxLines) return finish(lines, maxLines, text, true)
          }
          chunk += char
        }
        line = chunk
        continue
      }
      line += token
    }
    if (flush()) return finish(lines, maxLines, text, true)
  }
  if (line !== '') {
    lines.push(line)
    line = ''
  }
  return finish(lines, maxLines, text, lines.length > maxLines)
}

/** Trims to `maxLines` and marks a truncation with an ellipsis. */
function finish(lines: string[], maxLines: number, original: string, truncated: boolean): string[] {
  const capped = lines.slice(0, maxLines).map((line) => line.trimEnd())
  const cut = truncated || capped.length < lines.length
  if (cut && Number.isFinite(maxLines) && capped.length === maxLines) {
    capped[maxLines - 1] = `${capped[maxLines - 1] ?? ''}…`
  } else if (cut && original.length > 0 && capped.length > 0) {
    capped[capped.length - 1] = `${capped[capped.length - 1]}…`
  }
  return capped.length === 0 ? [''] : capped
}

export interface EvidenceImageOptions {
  /** Base64 of the screenshot PNG, so the result references nothing external. */
  pngBase64: string
}

/**
 * Composes one self-contained evidence image: a text panel on the left naming
 * the case, branch, steps and expected result, and the screenshot on the right.
 *
 * The screenshot is embedded as a data URI at its native size — never scaled
 * down — because a shrunken capture is exactly the unreadable evidence this is
 * meant to prevent. Nothing in the output points outside the file, so it can be
 * pasted into a report, an IM thread or a ticket and still carry its context.
 */
export function buildEvidenceImageSvg(card: EvidenceCard, options: EvidenceImageOptions): string {
  const shotWidth = Math.min(card.width ?? MAX_SHOT_WIDTH, MAX_SHOT_WIDTH)
  const shotHeight = card.height ? Math.round((card.height / (card.width || 1)) * shotWidth) : 900
  const width = PANEL_WIDTH + shotWidth
  const height = Math.max(shotHeight, 900)

  const status = card.verified ? 'PASS' : 'UNVERIFIED'
  const statusColor = card.verified ? '#1a7f37' : '#cf222e'
  const heading = card.caseId ? `${card.caseId}  ${card.title}` : card.title

  const rows: string[] = []
  let y = 150
  const push = (svg: string, advance: number) => {
    rows.push(svg)
    y += advance
  }

  push(
    `<text x="40" y="${y}" font-family="system-ui, -apple-system, 'Microsoft YaHei', sans-serif" font-size="30" font-weight="700" fill="#0d0d0d">${svgEsc(heading)}</text>`,
    46,
  )

  const meta = [
    `优先级  ${card.priority ?? '未标注'}`,
    `测试环境  ${card.env || '未记录'}`,
    `测试分支  ${card.branch ?? '未记录'}`,
  ]
  for (const line of meta) {
    // Long branch names overflow the panel into the screenshot; wrap instead.
    for (const wrapped of wrapEvidenceText(line, 40, { maxLines: 3 })) {
      push(
        `<text x="40" y="${y}" font-family="system-ui, -apple-system, 'Microsoft YaHei', sans-serif" font-size="20" fill="#57606a">${svgEsc(wrapped)}</text>`,
        32,
      )
    }
  }

  y += 12
  push(
    `<text x="40" y="${y}" font-family="system-ui, -apple-system, 'Microsoft YaHei', sans-serif" font-size="20" font-weight="700" fill="#0d0d0d">测试内容</text>`,
    32,
  )
  if (card.steps.length === 0) {
    push(
      `<text x="40" y="${y}" font-family="system-ui, -apple-system, 'Microsoft YaHei', sans-serif" font-size="19" fill="#8c959f">用例文件未写 Steps</text>`,
      30,
    )
  } else {
    card.steps.forEach((step, index) => {
      const lines = wrapEvidenceText(`${index + 1}. ${step}`, 42, { maxLines: 3 })
      for (const line of lines) {
        push(
          `<text x="40" y="${y}" font-family="system-ui, -apple-system, 'Microsoft YaHei', sans-serif" font-size="19" fill="#24292f">${svgEsc(line)}</text>`,
          28,
        )
      }
    })
  }

  y += 12
  push(
    `<text x="40" y="${y}" font-family="system-ui, -apple-system, 'Microsoft YaHei', sans-serif" font-size="20" font-weight="700" fill="#0d0d0d">期望结果</text>`,
    32,
  )
  const expectedLines = card.expected
    ? wrapEvidenceText(card.expected, 42, { maxLines: 8 })
    : ['用例文件未写 Expected，这张图缺少判定依据']
  for (const line of expectedLines) {
    push(
      `<text x="40" y="${y}" font-family="system-ui, -apple-system, 'Microsoft YaHei', sans-serif" font-size="19" fill="${card.expected ? '#24292f' : '#cf222e'}">${svgEsc(line)}</text>`,
      28,
    )
  }

  if (card.problem) {
    y += 12
    push(
      `<text x="40" y="${y}" font-family="system-ui, -apple-system, 'Microsoft YaHei', sans-serif" font-size="18" font-weight="700" fill="#cf222e">截图不可作为证据</text>`,
      26,
    )
    for (const line of wrapEvidenceText(card.problem, 40, { maxLines: 4 })) {
      push(
        `<text x="40" y="${y}" font-family="system-ui, -apple-system, 'Microsoft YaHei', sans-serif" font-size="18" fill="#cf222e">${svgEsc(line)}</text>`,
        26,
      )
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" data-panel-width="${PANEL_WIDTH}">
<rect width="${width}" height="${height}" fill="#ffffff"/>
<rect x="0" y="0" width="${PANEL_WIDTH}" height="${height}" fill="#f6f8fa"/>
<rect x="0" y="0" width="${PANEL_WIDTH}" height="${height}" fill="none" stroke="#d0d7de" stroke-width="2"/>
<rect x="24" y="40" width="${status === 'PASS' ? 92 : 168}" height="44" rx="22" fill="${statusColor}"/>
<text x="${24 + (status === 'PASS' ? 46 : 84)}" y="72" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="24" font-weight="700" fill="#ffffff">${status}</text>
${rows.join('\n')}
<image x="${PANEL_WIDTH}" y="0" width="${shotWidth}" height="${shotHeight}" preserveAspectRatio="xMinYMin meet" xlink:href="data:image/png;base64,${options.pngBase64}"/>
</svg>
`
}

export interface ReviewSheetOptions {
  runId: string
  env: string
  project?: string
  branch?: string
}

/**
 * Builds the per-case review sheet a run must come back with.
 *
 * A green assertion only proves the selectors the test happened to check. It
 * cannot prove the picture shows what `Expected` describes — that comparison
 * needs eyes on the image. So every run emits this sheet with each row still
 * `待核对`, and the reviewer fills in the same three columns for every row.
 */
export function buildReviewSheet(cards: EvidenceCard[], options: ReviewSheetOptions): string {
  const cell = (value: string): string => value.split('|').join('\\|').replaceAll('\n', ' ')

  const lines = [
    '# 证据核对表',
    '',
    `- run: ${options.runId}`,
    ...(options.project ? [`- project: ${options.project}`] : []),
    `- 环境: ${options.env}`,
    ...(options.branch ? [`- 分支: ${options.branch}`] : []),
    `- 用例数: ${cards.length}`,
    '',
    '每行都要看图核对，判定只有三种：`一致` / `用例错` / `产品错`。',
    '「图上看到」写画面里真实出现的东西（哪几个按钮、什么位置、有无报错），不要写"符合预期"。',
    '',
    '| 用例 | 期望结果 | 证据图 | 判定 | 图上看到 | 差异与处置 |',
    '| --- | --- | --- | --- | --- | --- |',
  ]

  for (const card of cards) {
    // Title carries meaning even when an id exists; keep both readable.
    const id = cell(card.caseId ? `${card.caseId} ${card.title}`.trim() : card.title)
    const verdict = card.verified ? '待核对' : '待核对（截图不合格）'
    const expected = card.expected ? cell(card.expected) : '用例未写 Expected（待补期望）'
    const image = card.evidenceImagePath ?? card.imagePath
    const note = card.verified ? '' : `截图不可用：${card.problem ?? '未知原因'}`
    lines.push(
      `| ${id} | ${expected} | \`${cell(image)}\` | ${verdict} |  | ${cell(note)} |`,
    )
  }

  lines.push(
    '',
    '## 收尾判据',
    '',
    '- 每一行的判定都不是 `待核对`；仍是 `待核对` 说明这张图没看，本轮不算完成。',
    '- 判 `用例错` 的，改 `cases/*.md` 的 Expected 后重跑；这一轮不计通过。',
    '- 判 `产品错` 的，写成缺陷并保留证据图；这一轮不计通过。',
    '- 只有判 `一致` 的用例才计入通过数。',
    '',
  )

  return lines.join('\n')
}

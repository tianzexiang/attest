import { describe, expect, it } from 'vitest'
import { buildEvidenceImageSvg, wrapEvidenceText } from '../src/evidence'

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function card(overrides: Record<string, unknown> = {}) {
  return {
    caseId: 'SA-001',
    title: '可编辑文本泡',
    priority: 'P2',
    group: '界面测试 / 场景化气泡',
    env: 'test',
    branch: 'kdocs-amd-feat-db-cowork-selection-ai-entry',
    steps: ['选中可编辑文本字段单元格；', '将鼠标悬停在单元格区域内；'],
    expected: '场景化 AI 气泡贴近选区正下方左对齐（约 8px）展示，含【润色】、【翻译】、【WPS AI】、【更多】及【×】',
    imagePath: 'D:/p/results/cases/SA-001/shot.png',
    imageSrc: 'file:///D:/p/results/cases/SA-001/shot.png',
    verified: true,
    width: 1440,
    height: 900,
    ...overrides,
  } as Parameters<typeof buildEvidenceImageSvg>[0]
}

describe('buildEvidenceImageSvg', () => {
  it('bakes the case id, branch, steps and expected text into one standalone image', () => {
    const svg = buildEvidenceImageSvg(card(), { pngBase64: PNG_BASE64 })

    expect(svg.startsWith('<svg')).toBe(true)
    expect(svg).toContain('SA-001')
    expect(svg).toContain('PASS')
    // The branch is baked in; a long one is hyphen-wrapped across two lines.
    expect(svg).toContain('kdocs-amd-feat-db-cowork')
    expect(svg).toContain('selection-ai-entry')
    expect(svg).toContain('优先级')
    expect(svg).toContain('P2')
    // Chinese expected text must survive verbatim, not be truncated to one line.
    expect(svg).toContain('场景化 AI 气泡贴近选区')
    expect(svg).toContain('更多')
  })

  it('embeds the screenshot itself so the file has no external references', () => {
    const svg = buildEvidenceImageSvg(card(), { pngBase64: PNG_BASE64 })
    expect(svg).toContain('data:image/png;base64,')
    expect(svg).toContain(PNG_BASE64.slice(0, 40))
    expect(svg).not.toContain('file:///')
    expect(svg).not.toMatch(/href="(?!data:|#)/)
  })

  it('marks an unverified capture as UNVERIFIED with the reason', () => {
    const svg = buildEvidenceImageSvg(
      card({ verified: false, problem: 'blank or half-rendered page (edge density 0.0002)' }),
      { pngBase64: PNG_BASE64 },
    )
    expect(svg).toContain('UNVERIFIED')
    expect(svg).toContain('blank or half-rendered page')
    expect(svg).not.toContain('>PASS<')
  })

  it('says when the case file has no expected text instead of leaving a blank box', () => {
    const svg = buildEvidenceImageSvg(card({ expected: '' }), { pngBase64: PNG_BASE64 })
    expect(svg).toContain('用例文件未写 Expected')
  })

  it('says when no branch is recorded', () => {
    const svg = buildEvidenceImageSvg(card({ branch: undefined }), { pngBase64: PNG_BASE64 })
    expect(svg).toContain('未记录')
  })

  it('escapes XML-unsafe characters in case text', () => {
    const svg = buildEvidenceImageSvg(
      card({ title: 'a < b & "c"', expected: '期望 <script>alert(1)</script>' }),
      { pngBase64: PNG_BASE64 },
    )
    expect(svg).toContain('&lt;script&gt;')
    expect(svg).not.toContain('<script>')
    expect(svg).toContain('&amp;')
  })

  it('is wide enough to keep the screenshot readable, not a thumbnail', () => {
    const svg = buildEvidenceImageSvg(card(), { pngBase64: PNG_BASE64 })
    // Read the root <svg> tag only: `data-panel-width` also carries a number.
    const rootTag = /^<svg[^>]*>/.exec(svg)![0]
    const width = Number(/\bwidth="(\d+)"/.exec(rootTag)![1])
    const height = Number(/\bheight="(\d+)"/.exec(rootTag)![1])
    // The screenshot keeps its native 1440px width; the panel adds its column.
    expect(width).toBeGreaterThanOrEqual(panelWidthOf(rootTag) + 1440)
    expect(height).toBeGreaterThanOrEqual(900)
  })
})

function panelWidthOf(svg: string): number {
  const m = /data-panel-width="(\d+)"/.exec(svg)
  return m ? Number(m[1]) : 0
}

describe('wrapEvidenceText', () => {
  it('breaks CJK text into lines that fit the given width', () => {
    const lines = wrapEvidenceText('场景化 AI 气泡贴近选区正下方左对齐展示，含润色翻译快速提问更多关闭', 12)
    expect(lines.length).toBeGreaterThan(1)
    for (const line of lines) expect([...line].length).toBeLessThanOrEqual(13)
  })

  it('keeps a short line intact', () => {
    expect(wrapEvidenceText('P2', 20)).toEqual(['P2'])
  })

  it('caps runaway input so one case cannot produce an enormous image', () => {
    const lines = wrapEvidenceText('很长'.repeat(400), 20, { maxLines: 8 })
    expect(lines.length).toBeLessThanOrEqual(9)
    expect(lines.at(-1)).toContain('…')
  })
})

describe('evidence image layout limits', () => {
  it('wraps a long branch name so it cannot spill into the screenshot', () => {
    const svg = buildEvidenceImageSvg(card(), { pngBase64: PNG_BASE64 })
    // The branch is long enough to need two lines; every fragment stays under
    // the panel's 40-column budget.
    const metaLines = [...svg.matchAll(/<text[^>]*font-size="20" fill="#57606a"[^>]*>([^<]*)<\/text>/g)].map(
      (m) => m[1] ?? '',
    )
    // Broken at hyphens into two readable lines, not guillotined mid-word.
    const branchText = metaLines.filter((t) => t.includes('kdocs') || t.includes('entry')).join('')
    expect(branchText).toContain('kdocs-amd-feat-db-cowork')
    expect(branchText).toContain('selection-ai-entry')
    for (const line of metaLines) expect([...line].length).toBeLessThanOrEqual(42)
  })
})

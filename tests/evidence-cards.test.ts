import { describe, expect, it } from 'vitest'
import { buildEvidenceCards, renderEvidenceCardsHtml } from '../src/evidence'
import type { CollectedScreenshot } from '../src/types'

function shot(overrides: Partial<CollectedScreenshot> = {}): CollectedScreenshot {
  return {
    kind: 'case',
    category: 'cases/SA-001',
    caseId: 'SA-001',
    title: 'SA-001 可编辑文本泡',
    path: 'D:/p/screenshots/results/cases/SA-001/SA-001.png',
    sourcePath: 'D:/p/reports/r/e2e/results/SA-001.png',
    ...overrides,
  }
}

describe('buildEvidenceCards', () => {
  it('joins a screenshot with its case detail', () => {
    const cards = buildEvidenceCards({
      screenshots: [shot()],
      cases: new Map([
        [
          'SA-001',
          {
            id: 'SA-001',
            title: '可编辑文本泡',
            priority: 'P2',
            group: '界面测试',
            branch: 'kdocs-amd-feat-db-cowork-selection-ai-entry',
            steps: ['选中单元格；'],
            expected: '气泡含【润色】',
          },
        ],
      ]),
      run: { env: 'test', project: 'dbsheet' },
      inspections: new Map([['D:/p/screenshots/results/cases/SA-001/SA-001.png', { ok: true, path: 'x', width: 1280, height: 720, bytes: 100 }]]),
    })

    expect(cards).toHaveLength(1)
    const card = cards[0]!
    expect(card.caseId).toBe('SA-001')
    expect(card.priority).toBe('P2')
    expect(card.expected).toBe('气泡含【润色】')
    expect(card.branch).toBe('kdocs-amd-feat-db-cowork-selection-ai-entry')
    expect(card.env).toBe('test')
    expect(card.verified).toBe(true)
  })

  it('marks a screenshot as unverified when inspection failed', () => {
    const cards = buildEvidenceCards({
      screenshots: [shot()],
      cases: new Map(),
      run: { env: 'test', project: 'dbsheet' },
      inspections: new Map([
        ['D:/p/screenshots/results/cases/SA-001/SA-001.png', { ok: false, path: 'x', problem: 'too small' }],
      ]),
    })
    expect(cards[0]!.verified).toBe(false)
    expect(cards[0]!.problem).toBe('too small')
  })

  it('falls back to the env from the case when the run env is absent', () => {
    const cards = buildEvidenceCards({
      screenshots: [shot()],
      cases: new Map([['SA-001', { id: 'SA-001', title: 't', env: 'test_perf', steps: [], expected: '' }]]),
      run: { env: '', project: 'dbsheet' },
      inspections: new Map(),
    })
    expect(cards[0]!.env).toBe('test_perf')
  })
})

describe('renderEvidenceCardsHtml', () => {
  it('renders case id, status, branch and expected text', () => {
    const cards = buildEvidenceCards({
      screenshots: [shot()],
      cases: new Map([
        [
          'SA-001',
          {
            id: 'SA-001',
            title: '可编辑文本泡',
            branch: 'kdocs-amd-feat-branch',
            expected: '气泡含【润色】',
            steps: ['选中单元格；'],
          },
        ],
      ]),
      run: { env: 'test', project: 'dbsheet' },
      inspections: new Map([['D:/p/screenshots/results/cases/SA-001/SA-001.png', { ok: true, path: 'x', width: 1280, height: 720, bytes: 100 }]]),
    })

    const html = renderEvidenceCardsHtml(cards)
    expect(html).toContain('SA-001')
    expect(html).toContain('PASS')
    expect(html).toContain('kdocs-amd-feat-branch')
    expect(html).toContain('气泡含【润色】')
    expect(html).toContain('SA-001.png')
  })

  it('flags an unverified screenshot visibly instead of pretending it passed', () => {
    const cards = buildEvidenceCards({
      screenshots: [shot()],
      cases: new Map(),
      run: { env: 'test', project: 'dbsheet' },
      inspections: new Map([
        ['D:/p/screenshots/results/cases/SA-001/SA-001.png', { ok: false, path: 'x', problem: 'not a png (bad signature)' }],
      ]),
    })
    const html = renderEvidenceCardsHtml(cards)
    expect(html).toContain('UNVERIFIED')
    expect(html).toContain('not a png')
  })
})

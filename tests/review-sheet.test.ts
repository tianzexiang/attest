import { describe, expect, it } from 'vitest'
import { buildReviewSheet } from '../src/evidence'
import type { EvidenceCard } from '../src/evidence'

function card(overrides: Partial<EvidenceCard> = {}): EvidenceCard {
  return {
    caseId: 'SA-001',
    title: '可编辑文本泡',
    priority: 'P2',
    env: 'test',
    branch: 'kdocs-amd-feat-branch',
    steps: ['选中单元格；'],
    expected: '气泡含【润色】【翻译】【WPS AI】【更多】【×】',
    imagePath: 'D:/p/screenshots/results/cases/SA-001/001.png',
    imageSrc: 'file:///D:/p/screenshots/results/cases/SA-001/001.png',
    verified: true,
    width: 1440,
    height: 900,
    evidenceImagePath: 'D:/p/screenshots/results/cases/SA-001/001.evidence.svg',
    evidenceImageSrc: 'file:///D:/p/screenshots/results/cases/SA-001/001.evidence.svg',
    ...overrides,
  }
}

describe('buildReviewSheet', () => {
  it('emits one row per case, each left explicitly un-reviewed', () => {
    const md = buildReviewSheet([card(), card({ caseId: 'SA-002', title: '只读文本泡' })], {
      runId: 'run-1',
      env: 'test',
      branch: 'kdocs-amd-feat-branch',
    })

    expect(md).toContain('SA-001')
    expect(md).toContain('SA-002')
    // Every row starts as an open question, so a run cannot look finished on its own.
    const rows = md.split('\n').filter((line) => line.startsWith('| SA-'))
    expect(rows).toHaveLength(2)
    for (const row of rows) expect(row).toContain('待核对')
  })

  it('puts the expected result and the evidence image path on the same row', () => {
    const md = buildReviewSheet([card()], { runId: 'run-1', env: 'test' })
    const row = md.split('\n').find((line) => line.includes('SA-001'))
    expect(row).toContain('气泡含【润色】')
    expect(row).toContain('001.evidence.svg')
  })

  it('names the three allowed verdicts so the reviewer is not inventing categories', () => {
    const md = buildReviewSheet([card()], { runId: 'run-1', env: 'test' })
    expect(md).toContain('一致')
    expect(md).toContain('用例错')
    expect(md).toContain('产品错')
  })

  it('demands the visible element be quoted, not just a verdict', () => {
    const md = buildReviewSheet([card()], { runId: 'run-1', env: 'test' })
    expect(md).toContain('图上看到')
  })

  it('flags a case whose file has no Expected as un-reviewable instead of leaving it blank', () => {
    const md = buildReviewSheet([card({ expected: '' })], { runId: 'run-1', env: 'test' })
    expect(md).toContain('用例未写 Expected')
    expect(md).toContain('待补期望')
  })

  it('flags an unverified screenshot so the reviewer knows the picture itself is unusable', () => {
    const md = buildReviewSheet([card({ verified: false, problem: 'blank page' })], {
      runId: 'run-1',
      env: 'test',
    })
    expect(md).toContain('截图不合格')
    expect(md).toContain('blank page')
  })

  it('escapes pipe characters so a case title cannot break the table', () => {
    const md = buildReviewSheet([card({ title: 'a | b' })], { runId: 'run-1', env: 'test' })
    const row = md.split('\n').find((line) => line.includes('SA-001'))!
    expect(row).toContain(String.raw`a \| b`)
  })
})

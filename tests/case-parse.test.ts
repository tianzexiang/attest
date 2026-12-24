import { describe, expect, it } from 'vitest'
import { parseCaseFile } from '../src/evidence'

const CASE_MD = `# 框选 AI — E2E 用例

---

## SA-001: 可编辑文本泡

- **优先级**: P2
- **分组**: 界面测试 / 场景化气泡
- **Environment**: test
- **Branch**: kdocs-amd-feat-db-cowork-selection-ai-entry

### Steps

1. 选中可编辑文本字段单元格；
2. 将鼠标悬停在该单元格区域内；

### Expected

- 场景化 AI 气泡贴近选区展示，含【润色】、【翻译】、【WPS AI】、【更多】及【×】

---

## SA-002: 只读文本泡

- **优先级**: P1

### Expected

- 气泡仅含【AI 解读】与【WPS AI】
`

describe('parseCaseFile', () => {
  it('splits cases by heading and keeps metadata, steps and expected', () => {
    const cases = parseCaseFile(CASE_MD)
    expect(cases.map((c) => c.id)).toEqual(['SA-001', 'SA-002'])

    const first = cases[0]!
    expect(first.title).toBe('可编辑文本泡')
    expect(first.priority).toBe('P2')
    expect(first.group).toBe('界面测试 / 场景化气泡')
    expect(first.env).toBe('test')
    expect(first.branch).toBe('kdocs-amd-feat-db-cowork-selection-ai-entry')
    expect(first.steps).toEqual(['选中可编辑文本字段单元格；', '将鼠标悬停在该单元格区域内；'])
    expect(first.expected).toBe('场景化 AI 气泡贴近选区展示，含【润色】、【翻译】、【WPS AI】、【更多】及【×】')
  })

  it('tolerates missing metadata and missing expected', () => {
    const cases = parseCaseFile('# only a title\n')
    expect(cases).toEqual([])
  })

  it('strips list markers from expected bullets', () => {
    const [first] = parseCaseFile(CASE_MD)
    expect(first!.expected.startsWith('- ')).toBe(false)
  })
})

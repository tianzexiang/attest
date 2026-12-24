import { readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ensureDir, fileExists, writeJsonAtomic } from '../core/fs'
import { type EvidenceCard, renderEvidenceCardsHtml } from '../evidence'
import type { RunSummary } from '../types'

export interface CreateReportOptions {
  runDir: string
  summary: RunSummary
  meta: Record<string, unknown>
  /** 用例证据卡：截图 + 用例 ID + 测试分支 + 期望结果。 */
  evidenceCards?: EvidenceCard[]
}

export interface CreatedReport {
  report: string
  summary: string
  log?: string
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function renderSummaryMarkdown(summary: RunSummary, evidenceCards: EvidenceCard[] = []): string {
  const lines = [
    '# attest report',
    '',
    `- Project: ${summary.project}`,
    `- Environment: ${summary.env}`,
    `- Status: ${summary.ok ? 'PASSED' : 'FAILED'}`,
    `- Passed: ${summary.passed}`,
    `- Failed: ${summary.failed}`,
    ...(summary.log ? [`- Log: ${summary.log}`] : []),
    '',
    '## Failures',
    '',
  ]

  if (summary.failures.length === 0) {
    lines.push('No failures.', '')
  } else {
    summary.failures.forEach((failure, index) => {
      const heading = failure.caseId
        ? `${failure.caseId}: ${failure.title}`
        : failure.title || `Failure ${index + 1}`
      lines.push(`### ${heading}`, '')
      if (failure.error) {
        lines.push('```', failure.error, '```', '')
      }
      if (failure.screenshot) {
        lines.push(`Screenshot: ${failure.screenshot}`, '')
      }
      if (failure.evidenceScreenshot) {
        lines.push(`Evidence Screenshot: ${failure.evidenceScreenshot}`, '')
      }
      if (failure.trace) {
        lines.push(`Trace: ${failure.trace}`, '')
      }
    })
  }

  if (evidenceCards.length > 0) {
    lines.push('## Evidence', '')
    for (const card of evidenceCards) {
      const heading = card.caseId ? `${card.caseId} ${card.title}`.trim() : card.title
      lines.push(`### ${card.verified ? 'PASS' : 'UNVERIFIED'} — ${heading}`, '')
      if (card.priority) lines.push(`- 优先级: ${card.priority}`)
      if (card.env) lines.push(`- 测试环境: ${card.env}`)
      if (card.branch) lines.push(`- 测试分支: ${card.branch}`)
      if (card.expected) lines.push(`- 期望结果: ${card.expected}`)
      if (card.steps.length > 0) lines.push(`- 测试内容: ${card.steps.join(' / ')}`)
      lines.push(`- 截图: ${card.imagePath}`)
      if (card.problem) lines.push(`- 截图问题: ${card.problem}`)
      lines.push('')
    }
  }

  if (summary.screenshots) {
    lines.push(
      '## Screenshots',
      '',
      `- Results: ${summary.screenshots.resultsDir}`,
      `- Tmp: ${summary.screenshots.tmpDir}`,
      '',
    )
    if (summary.screenshots.files.length === 0) {
      lines.push('No screenshots collected.', '')
    } else {
      for (const file of summary.screenshots.files) {
        lines.push(`- [${file.category}] ${file.title}: ${file.path}`)
      }
      lines.push('')
    }
  }

  return `${lines.join('\n').trimEnd()}\n`
}

const EVIDENCE_CSS = `
.evidence-cards { display: flex; flex-direction: column; gap: 1.25rem; }
.ev-card { border: 1px solid #d0d7de; border-radius: 8px; padding: 1rem; background: #fff; }
.ev-head { display: flex; align-items: center; gap: .5rem; margin-bottom: .5rem; }
.ev-badge { font-size: .75rem; font-weight: 700; padding: .125rem .5rem; border-radius: 999px; color: #fff; }
.ev-pass { background: #1a7f37; }
.ev-unverified { background: #cf222e; }
.ev-title { font-size: 1.05rem; }
.ev-meta { display: flex; flex-wrap: wrap; gap: 1rem; font-size: .85rem; color: #57606a; margin-bottom: .5rem; }
.ev-meta span { color: #8c959f; margin-right: .35rem; }
.ev-label { font-weight: 600; margin: .5rem 0 .25rem; }
.ev-expected { margin: 0; }
.ev-missing { color: #cf222e; }
.ev-problem { color: #cf222e; font-weight: 600; }
.ev-shot { margin: .75rem 0 0; }
.ev-shot img { display: block; width: 100%; max-width: 1600px; height: auto; border: 1px solid #d0d7de; border-radius: 6px; image-rendering: -webkit-optimize-contrast; }
.ev-shot figcaption { font-size: .75rem; color: #8c959f; word-break: break-all; margin-top: .25rem; }
.ev-dims { margin-left: auto; font-size: .78rem; color: #8c959f; }
`

function renderHtml(summary: RunSummary, evidenceCards: EvidenceCard[] = []): string {
  const status = summary.ok ? 'PASSED' : 'FAILED'
  const logRow = summary.log
    ? `<dt>Log</dt><dd>${escapeHtml(summary.log)}</dd>`
    : ''
  const failures =
    summary.failures.length === 0
      ? '<p>No failures.</p>'
      : `<ul>${summary.failures
          .map((failure) => {
            const heading = failure.caseId
              ? `${escapeHtml(failure.caseId)}: ${escapeHtml(failure.title)}`
              : escapeHtml(failure.title)
            const error = failure.error ? `<pre>${escapeHtml(failure.error)}</pre>` : ''
            const evidence = failure.evidenceScreenshot
              ? `<p>Evidence: <code>${escapeHtml(failure.evidenceScreenshot)}</code></p>`
              : ''
            return `<li><strong>${heading}</strong>${error}${evidence}</li>`
          })
          .join('')}</ul>`
  const screenshots = summary.screenshots
    ? `<h2>Screenshots</h2>
<p>Results: <code>${escapeHtml(summary.screenshots.resultsDir)}</code> | Tmp: <code>${escapeHtml(summary.screenshots.tmpDir)}</code></p>
${
  summary.screenshots.files.length === 0
    ? '<p>No screenshots collected.</p>'
    : `<ul>${summary.screenshots.files
        .map(
          (file) =>
            `<li><code>[${escapeHtml(file.category)}]</code> ${escapeHtml(file.title)}: <code>${escapeHtml(file.path)}</code></li>`,
        )
        .join('')}</ul>`
}`
    : ''

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>attest report</title>
<style>
body { font-family: system-ui, sans-serif; margin: 2rem; }
${EVIDENCE_CSS}
.status { font-weight: 600; }
.passed { color: #1a7f37; }
.failed { color: #cf222e; }
</style>
</head>
<body>
<h1>attest report</h1>
<p class="status ${summary.ok ? 'passed' : 'failed'}">${status}</p>
<dl>
<dt>Project</dt><dd>${escapeHtml(summary.project)}</dd>
<dt>Environment</dt><dd>${escapeHtml(summary.env)}</dd>
<dt>Passed</dt><dd>${summary.passed}</dd>
<dt>Failed</dt><dd>${summary.failed}</dd>
${logRow}
</dl>
<h2>Failures</h2>
${failures}
${evidenceCards.length > 0 ? `<h2>Evidence</h2>${renderEvidenceCardsHtml(evidenceCards)}` : ''}
${screenshots}
</body>
</html>
`
}

export async function createReport(options: CreateReportOptions): Promise<CreatedReport> {
  const { runDir, summary, meta } = options
  await ensureDir(runDir)

  await writeJsonAtomic(join(runDir, 'meta.json'), meta)

  const summaryPath = join(runDir, 'summary.md')
  await writeFile(summaryPath, renderSummaryMarkdown(summary, options.evidenceCards ?? []), 'utf8')
  const reportPath = join(runDir, 'index.html')
  await writeFile(reportPath, renderHtml(summary, options.evidenceCards ?? []), 'utf8')

  return { report: reportPath, summary: summaryPath, ...(summary.log ? { log: summary.log } : {}) }
}

export async function latestReport(projectDir: string): Promise<CreatedReport | null> {
  const reportsDir = join(projectDir, 'reports')

  let entries
  try {
    entries = await readdir(reportsDir, { withFileTypes: true })
  } catch {
    return null
  }

  const dirs = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))

  for (const name of dirs) {
    const dir = join(reportsDir, name)
    const report = join(dir, 'index.html')
    if (await fileExists(report)) {
      const log = join(projectDir, 'logs', `${name}.log`)
      return {
        report,
        summary: join(dir, 'summary.md'),
        ...((await fileExists(log)) ? { log } : {}),
      }
    }
  }

  return null
}

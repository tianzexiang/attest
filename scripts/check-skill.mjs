#!/usr/bin/env node
import { readFile, readdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REQUIRED_TRIGGERS = ['Attest', 'E2E', '端到端', '跑测试', '测试环境', '测试报告']
const MAX_BODY_LINES = 100
const PROHIBITION_PREFIX = /^(禁止|不要|不许)/
const MARKDOWN_LINK = /\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g
const REFERENCE_PATH = /(?:^|[\s(（`"'=])(references\/[A-Za-z0-9._/-]+\.md)/g
const DEFAULT_SKILL_DIR = fileURLToPath(new URL('../skill', import.meta.url))

function unquote(value) {
  const text = value.trim()
  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    return text.slice(1, -1)
  }
  return text
}

function parseFrontmatter(lines, errors) {
  const fields = {}
  const fieldLines = {}
  if ((lines[0] ?? '').trim() !== '---') {
    errors.push('SKILL.md:1: missing YAML frontmatter; start the file with ---')
    return { fields, fieldLines, bodyStart: 0 }
  }

  let end = -1
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index].trim() === '---') {
      end = index
      break
    }
  }
  if (end === -1) {
    errors.push('SKILL.md:1: frontmatter is not closed; add a --- line after the fields')
    return { fields, fieldLines, bodyStart: lines.length }
  }

  let key = null
  for (let index = 1; index < end; index += 1) {
    const line = lines[index]
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line)
    if (match) {
      key = match[1]
      fieldLines[key] = index + 1
      const value = match[2].trim()
      fields[key] = value === '>' || value === '|' ? '' : value
    } else if (key && line.trim()) {
      fields[key] = `${fields[key]} ${line.trim()}`.trim()
    }
  }
  return { fields, fieldLines, bodyStart: end + 1 }
}

function collectReferencePaths(text) {
  const references = new Set()
  for (const pattern of [MARKDOWN_LINK, REFERENCE_PATH]) {
    pattern.lastIndex = 0
    let match
    while ((match = pattern.exec(text)) !== null) {
      const target = match[1].split('#')[0]
      if (target.startsWith('references/')) {
        references.add(target)
      }
    }
  }
  return [...references]
}

function relativeMarkdownLinks(line) {
  const targets = []
  MARKDOWN_LINK.lastIndex = 0
  let match
  while ((match = MARKDOWN_LINK.exec(line)) !== null) {
    const target = match[1]
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) {
      continue
    }
    if (target.endsWith('.md')) {
      targets.push(target)
    }
  }
  return targets
}

function validateReferencePath(reference) {
  if (reference.includes('..')) {
    return 'reference path escapes the skill directory'
  }
  if (!/^references\/[^/]+\.md$/.test(reference)) {
    return 'reference must be a direct file under references/, for example references/workspace.md'
  }
  return null
}

async function checkReferences(skillDir, bodyStart, bodyLines, errors) {
  const references = collectReferencePaths(bodyLines.join('\n'))
  for (const reference of references) {
    const bodyIndex = bodyLines.findIndex((line) => line.includes(reference))
    const line = bodyStart + (bodyIndex === -1 ? 0 : bodyIndex) + 1
    const pathError = validateReferencePath(reference)
    if (pathError) {
      errors.push(`SKILL.md:${line}: ${pathError}: "${reference}"`)
      continue
    }
    try {
      const info = await stat(join(skillDir, reference))
      if (!info.isFile()) {
        errors.push(`SKILL.md:${line}: referenced file "${reference}" is not a file`)
      }
    } catch {
      errors.push(
        `SKILL.md:${line}: referenced file "${reference}" does not exist; create it or remove the pointer`,
      )
    }
  }
  return references
}

async function checkNestedReferences(skillDir, errors) {
  const referencesDir = join(skillDir, 'references')
  let entries
  try {
    entries = await readdir(referencesDir, { withFileTypes: true })
  } catch {
    return
  }

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) {
      continue
    }
    const path = join(referencesDir, entry.name)
    const lines = (await readFile(path, 'utf8')).split(/\r?\n/)
    lines.forEach((line, index) => {
      const nested = new Set([
        ...collectReferencePaths(line),
        ...relativeMarkdownLinks(line).filter((target) => !target.startsWith('references/')),
      ])
      for (const target of nested) {
        errors.push(
          `references/${entry.name}:${index + 1}: nested reference "${target}"; link reference files from SKILL.md only`,
        )
      }
    })
  }
}

async function main() {
  const skillDir = resolve(process.argv[2] ?? DEFAULT_SKILL_DIR)
  const errors = []

  let skillFile
  try {
    skillFile = await readFile(join(skillDir, 'SKILL.md'), 'utf8')
  } catch {
    console.error('skill check: FAILED')
    console.error(`- ${join(skillDir, 'SKILL.md')}: file does not exist`)
    process.exit(1)
  }

  const lines = skillFile.split(/\r?\n/)
  const { fields, fieldLines, bodyStart } = parseFrontmatter(lines, errors)

  const name = unquote(fields.name ?? '')
  const nameLine = fieldLines.name ?? 2
  if (name !== 'attest') {
    errors.push(`SKILL.md:${nameLine}: frontmatter name must be "attest", got "${name || '(missing)'}"`)
  }

  const description = unquote(fields.description ?? '')
  const descriptionLine = fieldLines.description ?? 2
  if (!description) {
    errors.push(`SKILL.md:${descriptionLine}: frontmatter description is empty; state when to use the skill`)
  } else {
    for (const trigger of REQUIRED_TRIGGERS) {
      if (!description.toLowerCase().includes(trigger.toLowerCase())) {
        errors.push(
          `SKILL.md:${descriptionLine}: description is missing trigger "${trigger}"; add when to use this skill`,
        )
      }
    }
  }

  const bodyLines = lines.slice(bodyStart)
  while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1].trim() === '') {
    bodyLines.pop()
  }

  if (bodyLines.length > MAX_BODY_LINES) {
    errors.push(
      `SKILL.md:${bodyStart + MAX_BODY_LINES + 1}: main body has ${bodyLines.length} lines; keep it at ${MAX_BODY_LINES} or fewer and move detail to references/`,
    )
  }

  bodyLines.forEach((line, index) => {
    const stripped = line.replace(
      /^\s*(?:>\s*)*(?:[-*+]\s+|\d+[.)]\s+|#{1,6}\s+)?/,
      '',
    )
    if (PROHIBITION_PREFIX.test(stripped)) {
      errors.push(
        `SKILL.md:${bodyStart + index + 1}: bare prohibition "${line.trim()}"; replace it with a positive, detectable action or a machine gate`,
      )
    }
  })

  const references = await checkReferences(skillDir, bodyStart, bodyLines, errors)
  await checkNestedReferences(skillDir, errors)

  if (errors.length > 0) {
    console.error(`skill check: FAILED (${errors.length} error${errors.length === 1 ? '' : 's'})`)
    for (const error of errors) {
      console.error(`- ${error}`)
    }
    process.exit(1)
  }

  console.log(
    `skill check: OK (body ${bodyLines.length} lines, ${references.length} reference${references.length === 1 ? '' : 's'})`,
  )
}

main().catch((error) => {
  console.error('skill check: FAILED')
  console.error(`- ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})

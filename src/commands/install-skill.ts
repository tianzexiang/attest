import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { AttestError, ok } from '../core/result'
import { findToolRoot } from '../runtime/project-runtime'
import type { AttestResult } from '../types'

export interface InstallSkillOptions {
  /** Install into <cwd>/.agents/skills/attest instead of ~/.agents/skills/attest. */
  project?: boolean
  target?: string
  registry?: string
  skipDeps?: boolean
  skipBrowser?: boolean
  json?: boolean
}

export interface InstalledSkill {
  skill: string
  cli: string
  bin: string
}

/**
 * Thin wrapper around scripts/install-skill.mjs, so a globally installed
 * `attest` can set up the agent skill without knowing any paths:
 * `npm i -g attest-<version>.tgz && attest install-skill`.
 */
export async function runInstallSkill(
  options: InstallSkillOptions = {},
): Promise<AttestResult<InstalledSkill>> {
  const toolRoot = findToolRoot()
  const script = join(toolRoot, 'scripts', 'install-skill.mjs')
  if (!existsSync(script)) {
    throw new AttestError(
      'INTERNAL_ERROR',
      `installer not found at ${script}; reinstall attest so scripts/install-skill.mjs is present`,
    )
  }

  const target = options.target
    ? resolve(options.target)
    : options.project === true
      ? join(process.cwd(), '.agents', 'skills', 'attest')
      : join(homedir(), '.agents', 'skills', 'attest')

  const args = [script, '--target', target]
  if (options.registry) args.push('--registry', options.registry)
  if (options.skipDeps === true) args.push('--skip-deps')
  if (options.skipBrowser === true) args.push('--skip-browser')

  await new Promise<void>((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, args, { stdio: 'inherit' })
    child.on('error', rejectPromise)
    child.on('close', (code) => {
      if (code === 0) {
        resolvePromise()
      } else {
        rejectPromise(
          new AttestError('COMMAND_FAILED', `install-skill failed with exit code ${code}`),
        )
      }
    })
  })

  return ok(
    {
      skill: join(target, 'SKILL.md'),
      cli: join(target, 'tool', 'bin', 'attest.mjs'),
      bin: join(target, 'bin'),
    },
    `attest skill installed at ${target}`,
  )
}

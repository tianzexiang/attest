import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export interface FakeE2EOptions {
  dir: string
  passed?: number
  failed?: number
  exitCode?: number
  stdout?: string
}

export interface FakeE2EInstall {
  binDir: string
  pathEnv: string
}

export async function installFakeE2E(options: FakeE2EOptions): Promise<FakeE2EInstall> {
  const binDir = join(options.dir, 'bin')
  await mkdir(binDir, { recursive: true })
  const passed = options.passed ?? 0
  const failed = options.failed ?? 0
  const exitCode = options.exitCode ?? (failed > 0 ? 1 : 0)
  const stdout = options.stdout ?? 'fake-e2e'

  const script = `#!/usr/bin/env node
const result = {
  passed: ${passed},
  failed: ${failed},
  failures: ${JSON.stringify(
    Array.from({ length: failed }, (_, i) => ({
      caseId: `CASE-${String(i + 1).padStart(3, '0')}`,
      title: `fake failure ${i + 1}`,
      error: 'fake error',
    })),
  )},
};
process.stdout.write(${JSON.stringify(`${stdout}\n`)});
process.stderr.write(JSON.stringify(result) + '\\n');
process.exit(${exitCode});
`
  const jsPath = join(binDir, 'e2e.mjs')
  await writeFile(jsPath, script, 'utf8')

  if (process.platform === 'win32') {
    await writeFile(
      join(binDir, 'e2e.cmd'),
      `@echo off\r\nnode "%~dp0e2e.mjs" %*\r\n`,
      'utf8',
    )
  } else {
    const shPath = join(binDir, 'e2e')
    await writeFile(shPath, `#!/bin/sh\nexec node "${jsPath}" "$@"\n`, 'utf8')
    await chmod(shPath, 0o755)
  }

  return {
    binDir,
    pathEnv: `${binDir}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH ?? ''}`,
  }
}

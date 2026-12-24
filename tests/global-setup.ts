import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const repoRoot = fileURLToPath(new URL('..', import.meta.url))

/**
 * Builds dist/ once before any test file runs. Both dist.smoke and
 * install-skill read dist/, and parallel per-file builds used to race
 * (one rm -rf'd dist while the other copied from it).
 */
export default async function buildDistOnce(): Promise<void> {
  const build = await execFileAsync(
    process.execPath,
    [join(repoRoot, 'scripts', 'build-dist.mjs')],
    { cwd: repoRoot, maxBuffer: 20 * 1024 * 1024 },
  )
  if (build.stderr.includes('build-dist:')) {
    throw new Error(build.stderr.trim())
  }
}

import { chmod, mkdir, mkdtemp, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { AttestError } from './result'

export async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true })
}

export async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

export async function readJson<T>(path: string): Promise<T> {
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    throw new AttestError(
      'INVALID_CONFIG',
      `cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  try {
    return JSON.parse(raw) as T
  } catch (error) {
    throw new AttestError(
      'INVALID_CONFIG',
      `invalid JSON in ${path}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

export async function writeJsonAtomic(
  path: string,
  value: unknown,
  mode = 0o600,
): Promise<void> {
  const dir = dirname(path)
  await ensureDir(dir)
  const temp = join(dir, `.${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`)
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await chmod(temp, mode).catch(() => undefined)
  await rename(temp, path)
}

export async function makeTempDir(prefix = 'attest-'): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix))
}

export async function chmod600(path: string): Promise<void> {
  await chmod(path, 0o600).catch(() => undefined)
}

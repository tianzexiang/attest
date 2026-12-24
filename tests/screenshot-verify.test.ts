import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { inspectScreenshot } from '../src/evidence'

/** Minimal valid PNG header: signature + IHDR with width/height. */
function pngBytes(width: number, height: number): Buffer {
  const buf = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8 // bit depth
  buf[25] = 6 // color type RGBA
  return buf
}

describe('inspectScreenshot', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'attest-evidence-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('accepts a real PNG and reports its size in bytes and pixels', async () => {
    const path = join(dir, 'shot.png')
    await writeFile(path, pngBytes(1440, 900))
    const result = await inspectScreenshot(path)
    expect(result.ok).toBe(true)
    expect(result.width).toBe(1440)
    expect(result.height).toBe(900)
    expect(result.bytes).toBe(33)
    expect(result.problem).toBeUndefined()
  })

  it('rejects a missing file', async () => {
    const result = await inspectScreenshot(join(dir, 'nope.png'))
    expect(result.ok).toBe(false)
    expect(result.problem).toMatch(/not found|missing/i)
  })

  it('rejects an empty placeholder file', async () => {
    const path = join(dir, 'empty.png')
    await writeFile(path, '')
    const result = await inspectScreenshot(path)
    expect(result.ok).toBe(false)
    expect(result.problem).toMatch(/empty/i)
  })

  it('rejects a file that is not a PNG', async () => {
    const path = join(dir, 'fake.png')
    await writeFile(path, 'this is not an image at all')
    const result = await inspectScreenshot(path)
    expect(result.ok).toBe(false)
    expect(result.problem).toMatch(/not a png|signature/i)
  })

  it('rejects a PNG too small to hold a full page', async () => {
    const path = join(dir, 'tiny.png')
    await writeFile(path, pngBytes(32, 32))
    const result = await inspectScreenshot(path)
    expect(result.ok).toBe(false)
    expect(result.problem).toMatch(/too small/i)
  })
})

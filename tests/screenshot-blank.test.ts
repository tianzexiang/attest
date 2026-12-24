import { deflateSync } from 'node:zlib'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { inspectScreenshot } from '../src/evidence'

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (const byte of buf) {
    c ^= byte
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

/** Builds a real 8-bit RGBA PNG from a pixel painter. */
function makePng(width: number, height: number, paint: (x: number, y: number) => [number, number, number]): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1)
    raw[rowStart] = 0 // filter: none
    for (let x = 0; x < width; x++) {
      const [r, g, b] = paint(x, y)
      const o = rowStart + 1 + x * 4
      raw[o] = r
      raw[o + 1] = g
      raw[o + 2] = b
      raw[o + 3] = 255
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

describe('inspectScreenshot pixel analysis', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'attest-blank-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('rejects a completely blank (solid colour) page as half-rendered', async () => {
    const path = join(dir, 'blank.png')
    await writeFile(path, makePng(1440, 900, () => [255, 255, 255]))
    const result = await inspectScreenshot(path)
    expect(result.ok).toBe(false)
    expect(result.problem).toMatch(/blank|single colour|half-rendered/i)
  })

  it('accepts a page with real content', async () => {
    const path = join(dir, 'content.png')
    // Text-like noise plus a coloured block: what a rendered page actually holds
    // (anti-aliased glyphs alone yield hundreds of colour levels).
    await writeFile(
      path,
      makePng(1440, 900, (x, y) => {
        if (x > 200 && x < 900 && y > 100 && y < 300) return [31, 105, 224]
        if (y > 400 && y < 405 && x % 9 < 3) return [13, 13, 13]
        if (x % 11 === 0 && y > 320) return [90, 90, 90]
        return [(x * 7) % 256, (y * 3) % 256, (x + y) % 256]
      }),
    )
    const result = await inspectScreenshot(path)
    expect(result.ok).toBe(true)
    expect(result.distinctColors).toBeGreaterThan(8)
  })

  it('rejects a page that is one colour plus a few stray pixels (loading skeleton)', async () => {
    const path = join(dir, 'skeleton.png')
    await writeFile(
      path,
      makePng(1440, 900, (x, y) => (x === 5 && y === 5 ? [200, 200, 200] : [255, 255, 255])),
    )
    const result = await inspectScreenshot(path)
    expect(result.ok).toBe(false)
    expect(result.problem).toMatch(/blank|half-rendered/i)
  })
})

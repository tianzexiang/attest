import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MIN_EDGE_DENSITY, inspectScreenshot } from '../src/evidence'
import { makePng } from './helpers/png'

/** A screen-like frame: text rules, borders and a toolbar block. */
function renderedPage(x: number, y: number): [number, number, number] {
  if (y < 40) return [240, 240, 240]
  if (y % 26 < 3) return [220, 220, 220]
  if (x < 120 && y % 90 < 30) return [225, 232, 240]
  if (y > 700 && (x * 31) % 97 < 9) return [40, 40, 40]
  if ((x + y) % 53 < 4) return [70, 70, 70]
  return [253, 253, 253]
}

describe('screenshot clarity', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'attest-clarity-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('rejects a capture too small to read the UI', async () => {
    const path = join(dir, 'thumb.png')
    await writeFile(path, makePng(800, 600, renderedPage))
    const result = await inspectScreenshot(path)
    expect(result.ok).toBe(false)
    expect(result.problem).toMatch(/too small/i)
  })

  it('rejects a blank frame even at full viewport size', async () => {
    const path = join(dir, 'blank.png')
    await writeFile(path, makePng(1440, 900, () => [255, 255, 255]))
    const result = await inspectScreenshot(path)
    expect(result.ok).toBe(false)
    expect(result.problem).toMatch(/blank|half-rendered/i)
    expect(result.edgeDensity).toBeLessThan(MIN_EDGE_DENSITY)
  })

  it('rejects a loading skeleton (near-flat with a few stray marks)', async () => {
    const path = join(dir, 'skeleton.png')
    await writeFile(
      path,
      makePng(1440, 900, (x, y) => (x === 7 && y === 9 ? [180, 180, 180] : [255, 255, 255])),
    )
    const result = await inspectScreenshot(path)
    expect(result.ok).toBe(false)
    expect(result.problem).toMatch(/blank|half-rendered/i)
  })

  it('accepts a rendered app screen', async () => {
    const path = join(dir, 'rendered.png')
    await writeFile(path, makePng(1440, 900, renderedPage))
    const result = await inspectScreenshot(path)
    expect(result.ok).toBe(true)
    expect(result.edgeDensity).toBeGreaterThanOrEqual(MIN_EDGE_DENSITY)
    expect(result.width).toBe(1440)
  })

  it('does not reject real captures of the app', async () => {
    const base = 'D:/code/wow/.attest/projects/dbsheet-blank-entry'
    const real = [
      `${base}/dbt-entry.png`,
      `${base}/home.png`,
      `${base}/screenshots/result/REG-016-sidebar-session.png`,
      `${base}/screenshots/result/REG-024-clarify.png`,
    ]
    for (const path of real) {
      const result = await inspectScreenshot(path)
      expect(result.ok, `${path}: ${result.problem ?? ''}`).toBe(true)
    }
  })
})

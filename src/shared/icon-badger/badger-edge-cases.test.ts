// Inputs that the golden samples do not cover: empty, faint, thin and wide images.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { describe, expect, it } from 'vitest'
import { renderBadgedIcon } from './badger'
import { normalizeIcon } from './normalize'
import { newImg, type Img } from './raster'

const swirl = (): Img => {
  const png = PNG.sync.read(readFileSync(join(__dirname, '__fixtures__', 'swirl-app.png')))
  return { width: png.width, height: png.height, channels: 4, data: new Uint8Array(png.data) }
}

/** A 1024 px RGBA image, transparent except a black rectangle of the given alpha. */
function rect(x0: number, y0: number, x1: number, y1: number, alpha: number): Img {
  const img = newImg(1024, 1024, 4)
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      img.data[(y * 1024 + x) * 4 + 3] = alpha
    }
  }
  return img
}

describe('normalizeIcon edge cases', () => {
  it('refuses an empty icon with its own error', () => {
    expect(() => normalizeIcon(newImg(1024, 1024, 4))).toThrow('The app icon is empty.')
  })

  it('takes an icon with no pixel above alpha 250 as a glyph', () => {
    expect(normalizeIcon(rect(200, 200, 824, 824, 200)).kind).toBe('glyph on white')
  })

  it('keeps a one-pixel line visible', () => {
    const { icon } = normalizeIcon(rect(0, 500, 1024, 501, 255))
    let dark = 0
    for (let i = 0; i < icon.data.length; i += 4) {
      if (icon.data[i + 3] > 128 && icon.data[i] < 128) {
        dark++
      }
    }
    expect(dark).toBeGreaterThan(0)
  })
})

describe('renderBadgedIcon edge cases', () => {
  it('refuses a badge too faint for the sticker style with its own error', () => {
    expect(() => renderBadgedIcon(swirl(), rect(0, 0, 1024, 1024, 5), 'sticker')).toThrow(
      'The badge is too faint for the sticker style.'
    )
  })

  // A full 1024 px render in plain TypeScript can take many seconds on a busy CI host.
  it('fits a wide badge under the curl', { timeout: 120_000 }, () => {
    const wide = rect(0, 448, 1024, 576, 255)
    for (const style of ['ref-match', 'page-curl', 'rolled-cylinder'] as const) {
      expect(renderBadgedIcon(swirl(), wide, style).width).toBe(1024)
    }
  })

  it('refuses a line too wide for the curl without drawing it', { timeout: 60_000 }, () => {
    for (const style of ['ref-match', 'page-curl'] as const) {
      expect(() => renderBadgedIcon(swirl(), rect(0, 500, 1024, 501, 255), style)).toThrow(
        'The badge does not fit under the curl.'
      )
    }
  })

  it('takes a badge too faint to count as visible under the curl', { timeout: 120_000 }, () => {
    expect(renderBadgedIcon(swirl(), rect(0, 0, 1024, 1024, 15), 'ref-match').width).toBe(1024)
  })
})

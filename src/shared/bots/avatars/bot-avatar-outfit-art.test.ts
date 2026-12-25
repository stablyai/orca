import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BOT_MASCOT_IDS } from '../../bot-avatar'
import { BOT_AVATAR_OUTFITS } from './bot-avatar-outfit'

const OUTFITS = join(__dirname, '../../bot-mascots/outfits')

type OutfitSheetFile = {
  sheet?: number[]
  layers?: Record<string, { rect?: number[]; faceRect?: number[]; at?: number[]; face?: string }>
}

// A picture draws one sprite by scaling the whole sheet down, which blends each sprite's edge with what
// lies next to it; this much clear space keeps a neighbour out at the smallest tile each sheet is drawn on.
const SHEET_GUTTER = { small: 8, large: 16 }
// Older GPUs take no texture over 4096 px a side.
const SHEET_MAX_SIDE = 4096

/** Canvas size from a WebP's extended (VP8X) header, the form an image with alpha is written in. */
function webpSize(file: string): number[] {
  const bytes = readFileSync(join(OUTFITS, file))
  if (bytes.toString('latin1', 12, 16) !== 'VP8X') {
    return []
  }
  return [bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1]
}

function art(file: string): OutfitSheetFile {
  return JSON.parse(readFileSync(join(OUTFITS, file), 'utf8'))
}

describe('outfit art', () => {
  it('has small and large sprite sheets and a phone sheet for every mascot in every outfit', () => {
    const missing: string[] = []
    for (const outfit of BOT_AVATAR_OUTFITS) {
      const small = art(`${outfit}.json`)
      const large = art(`large/${outfit}.json`)
      if (small.sheet?.length !== 2 || !existsSync(join(OUTFITS, `small/${outfit}.webp`))) {
        missing.push(`${outfit} small sheet`)
      }
      if (large.sheet?.length !== 2 || !existsSync(join(OUTFITS, `large/${outfit}.webp`))) {
        missing.push(`${outfit} large sheet`)
      }
      for (const id of BOT_MASCOT_IDS) {
        if (small.layers?.[id]?.rect?.length !== 4 || small.layers?.[id]?.at?.length !== 4) {
          missing.push(`${outfit}/${id} small`)
        }
        if (large.layers?.[id]?.rect?.length !== 4) {
          missing.push(`${outfit}/${id} large`)
        }
      }
      if (!existsSync(join(OUTFITS, `${outfit}.webp`))) {
        missing.push(`${outfit} sheet`)
      }
    }
    expect(missing).toEqual([])
  })

  it('keeps every sprite inside its sheet and clear of its neighbours', () => {
    const wrong: string[] = []
    for (const outfit of BOT_AVATAR_OUTFITS) {
      for (const size of ['small', 'large'] as const) {
        const file = art(size === 'small' ? `${outfit}.json` : `large/${outfit}.json`)
        const [width = 0, height = 0] = file.sheet ?? []
        if (webpSize(`${size}/${outfit}.webp`).join() !== [width, height].join()) {
          wrong.push(`${size}/${outfit} sheet size differs from its image`)
        }
        if (width > SHEET_MAX_SIDE || height > SHEET_MAX_SIDE) {
          wrong.push(`${size}/${outfit} sheet is over ${String(SHEET_MAX_SIDE)} px`)
        }
        const gutter = SHEET_GUTTER[size]
        const sprites = Object.entries(file.layers ?? {}).flatMap(([id, layer]) =>
          [layer.rect, layer.faceRect].flatMap((rect) => (rect ? [{ id, rect }] : []))
        )
        for (const [index, { id, rect }] of sprites.entries()) {
          const [x, y, w, h] = rect
          if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > width || y + h > height) {
            wrong.push(`${size}/${outfit}/${id} leaves the sheet`)
          }
          for (const other of sprites.slice(index + 1)) {
            const [ox, oy, ow, oh] = other.rect
            const apart =
              x >= ox + ow + gutter ||
              ox >= x + w + gutter ||
              y >= oy + oh + gutter ||
              oy >= y + h + gutter
            if (!apart) {
              wrong.push(`${size}/${outfit}/${id} is within ${String(gutter)} px of ${other.id}`)
            }
          }
        }
      }
    }
    expect(wrong).toEqual([])
  })

  it('has the redrawn mascot at both sizes wherever an outfit changes the face', () => {
    const missing: string[] = []
    for (const outfit of BOT_AVATAR_OUTFITS) {
      const small = art(`${outfit}.json`)
      const large = art(`large/${outfit}.json`)
      for (const [id, layer] of Object.entries(small.layers ?? {})) {
        if (!layer.face) {
          continue
        }
        if (layer.faceRect?.length !== 4) {
          missing.push(`${outfit}/${id} small`)
        }
        if (large.layers?.[id]?.faceRect?.length !== 4) {
          missing.push(`${outfit}/${id} large`)
        }
      }
    }
    expect(missing).toEqual([])
  })
})

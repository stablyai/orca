import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BOT_MASCOT_IDS } from '../bot-avatar'
import { BOT_AVATAR_OUTFITS } from './bot-avatar-outfit'

const OUTFITS = join(__dirname, '../bot-mascots/outfits')

type OutfitSheetFile = {
  sheet?: number[]
  layers?: Record<string, { rect?: number[]; at?: number[] }>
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
})

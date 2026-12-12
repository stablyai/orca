import { describe, expect, it } from 'vitest'
import {
  CODEX_PET_ANIMATIONS,
  CODEX_PET_LOOK_ANIMATIONS,
  applyCodexSpriteTimingDefaults,
  codexPetAnimationsForRows,
  codexPetLookCell,
  hasCodexPetLookRows,
  withCodexPetLookAnimations,
  type CustomPetSprite
} from './codex-pet-sprite-defaults'
import type { SpriteAnimation } from './pet-types'

function legacySprite(rows: number, withDurations = false): CustomPetSprite {
  const animations: Record<string, SpriteAnimation> = Object.fromEntries(
    Object.entries(CODEX_PET_ANIMATIONS).map(([name, anim]) => [
      name,
      withDurations
        ? {
            row: anim.row,
            frames: anim.frames,
            frameDurationsMs: [...(anim.frameDurationsMs ?? [])]
          }
        : { row: anim.row, frames: anim.frames }
    ])
  )
  return {
    frameWidth: 192,
    frameHeight: 208,
    columns: 8,
    rows,
    sheetWidth: 1536,
    sheetHeight: 208 * rows,
    fps: 8,
    defaultAnimation: 'idle',
    animations
  }
}

const LOOK_NAMES = Array.from({ length: 16 }, (_, i) => `look-${i}`)

describe('codexPetLookCell', () => {
  it('maps all 16 directions clockwise from up across rows 9-10', () => {
    expect(Array.from({ length: 16 }, (_, i) => codexPetLookCell(i))).toEqual([
      { row: 9, startColumn: 0 },
      { row: 9, startColumn: 1 },
      { row: 9, startColumn: 2 },
      { row: 9, startColumn: 3 },
      { row: 9, startColumn: 4 },
      { row: 9, startColumn: 5 },
      { row: 9, startColumn: 6 },
      { row: 9, startColumn: 7 },
      { row: 10, startColumn: 0 },
      { row: 10, startColumn: 1 },
      { row: 10, startColumn: 2 },
      { row: 10, startColumn: 3 },
      { row: 10, startColumn: 4 },
      { row: 10, startColumn: 5 },
      { row: 10, startColumn: 6 },
      { row: 10, startColumn: 7 }
    ])
    expect(LOOK_NAMES.map((name) => CODEX_PET_LOOK_ANIMATIONS[name])).toEqual(
      Array.from({ length: 16 }, (_, i) => ({ ...codexPetLookCell(i), frames: 1 }))
    )
  })
})

describe('hasCodexPetLookRows', () => {
  it('requires both look rows and eight columns', () => {
    expect(hasCodexPetLookRows(11, 8)).toBe(true)
    expect(hasCodexPetLookRows(9, 8)).toBe(false)
    expect(hasCodexPetLookRows(10, 8)).toBe(false)
    expect(hasCodexPetLookRows(11, 7)).toBe(false)
  })
})

describe('applyCodexSpriteTimingDefaults look rows', () => {
  it('leaves v1 nine-row sheets with only the timed base animations', () => {
    const upgraded = applyCodexSpriteTimingDefaults(legacySprite(9))
    expect(Object.keys(upgraded.animations ?? {})).toEqual(Object.keys(CODEX_PET_ANIMATIONS))
    expect(upgraded.animations?.idle).toEqual(CODEX_PET_ANIMATIONS.idle)
  })

  it('adds all look stills to legacy v2 sheets alongside timed base rows', () => {
    const upgraded = applyCodexSpriteTimingDefaults(legacySprite(11))
    expect(Object.keys(upgraded.animations ?? {})).toEqual([
      ...Object.keys(CODEX_PET_ANIMATIONS),
      ...LOOK_NAMES
    ])
    expect(upgraded.animations?.idle).toEqual(CODEX_PET_ANIMATIONS.idle)
    expect(upgraded.animations?.['look-0']).toEqual({ row: 9, startColumn: 0, frames: 1 })
    expect(upgraded.animations?.['look-4']).toEqual({ row: 9, startColumn: 4, frames: 1 })
    expect(upgraded.animations?.['look-8']).toEqual({ row: 10, startColumn: 0, frames: 1 })
    expect(upgraded.animations?.['look-15']).toEqual({ row: 10, startColumn: 7, frames: 1 })
  })

  it('adds look stills to already-timed v2 sprites without retiming the base rows', () => {
    const sprite = legacySprite(11, true)
    const upgraded = applyCodexSpriteTimingDefaults(sprite)
    expect(Object.keys(upgraded.animations ?? {})).toHaveLength(25)
    expect(upgraded.animations?.idle).toEqual(sprite.animations?.idle)
  })

  it('retimes a legacy v2 sprite that already carries look stills', () => {
    const sprite = legacySprite(11)
    sprite.animations = { ...sprite.animations, ...CODEX_PET_LOOK_ANIMATIONS }
    const upgraded = applyCodexSpriteTimingDefaults(sprite)
    expect(Object.keys(upgraded.animations ?? {})).toHaveLength(25)
    expect(upgraded.animations?.idle).toEqual(CODEX_PET_ANIMATIONS.idle)
    expect(upgraded.animations?.['look-15']).toEqual({ row: 10, startColumn: 7, frames: 1 })
  })

  it('does not add look stills to a hand-authored layout on an 11-row sheet', () => {
    const sprite = legacySprite(11)
    sprite.animations = { idle: { row: 0, frames: 4 } }
    expect(applyCodexSpriteTimingDefaults(sprite)).toBe(sprite)
  })
})

describe('withCodexPetLookAnimations', () => {
  it('preserves author-defined look stills and fills only the missing ones', () => {
    const custom = { row: 10, frames: 1, startColumn: 2 }
    const animations = { ...CODEX_PET_ANIMATIONS, 'look-10': custom }
    const result = withCodexPetLookAnimations(animations, 11, 8)
    expect(result?.['look-10']).toBe(custom)
    expect(Object.keys(result ?? {})).toHaveLength(25)
  })

  it('returns the input unchanged for 10-row sheets', () => {
    const animations = { ...CODEX_PET_ANIMATIONS }
    expect(withCodexPetLookAnimations(animations, 10, 8)).toBe(animations)
  })
})

describe('codexPetAnimationsForRows', () => {
  it('gives v1 sheets the base nine and v2 sheets base plus look at a uniform fps', () => {
    expect(Object.keys(codexPetAnimationsForRows(9, 8, 12))).toHaveLength(9)
    const v2 = codexPetAnimationsForRows(11, 8, 12)
    expect(Object.keys(v2)).toHaveLength(25)
    expect(v2.idle.frameDurationsMs).toEqual(Array.from({ length: 6 }, () => 1000 / 12))
    expect(v2['look-3']).toEqual({ row: 9, startColumn: 3, frames: 1 })
  })
})

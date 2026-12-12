import type { CustomPet, SpriteAnimation } from './pet-types'

/** Mirror Codex CLI tui/src/pets so main import defaults and renderer legacy-upgrade fingerprints agree. */

export const CODEX_PET_SPRITESHEET_PATH = 'spritesheet.webp'
export const CODEX_PET_FRAME = { width: 192, height: 208 } as const
export const CODEX_PET_DEFAULT_ANIMATION = 'idle'
export const CODEX_PET_DEFAULT_FPS = 8
// Codex sheets are 8 columns wide (its widest rows run 8 frames).
export const CODEX_PET_DEFAULT_COLUMNS = 8

// As Codex animates pets: the final frame holds finalMs, others frameMs.
function appStateDurations(frames: number, frameMs: number, finalMs: number): number[] {
  return Array.from({ length: frames }, (_, i) => (i === frames - 1 ? finalMs : frameMs))
}

export const CODEX_PET_ANIMATIONS: Record<string, SpriteAnimation> = {
  idle: { row: 0, frames: 6, frameDurationsMs: [1680, 660, 660, 840, 840, 1920] },
  'running-right': { row: 1, frames: 8, frameDurationsMs: appStateDurations(8, 120, 220) },
  'running-left': { row: 2, frames: 8, frameDurationsMs: appStateDurations(8, 120, 220) },
  waving: { row: 3, frames: 4, frameDurationsMs: appStateDurations(4, 140, 280) },
  jumping: { row: 4, frames: 5, frameDurationsMs: appStateDurations(5, 140, 280) },
  failed: { row: 5, frames: 8, frameDurationsMs: appStateDurations(8, 140, 240) },
  waiting: { row: 6, frames: 6, frameDurationsMs: appStateDurations(6, 150, 260) },
  running: { row: 7, frames: 6, frameDurationsMs: appStateDurations(6, 120, 220) },
  review: { row: 8, frames: 6, frameDurationsMs: appStateDurations(6, 150, 280) }
}

// v2 sheets add rows 9-10: 16 stills starting at up, proceeding clockwise in 22.5 degree steps.
export const CODEX_PET_LOOK_FIRST_ROW = 9
export const CODEX_PET_LOOK_DIRECTIONS_PER_ROW = 8
export const CODEX_PET_LOOK_DIRECTION_COUNT = 16

/** Direction 0 = up, increasing clockwise; the suffix is that direction index. */
export function codexPetLookAnimationName(direction: number): string {
  return `look-${direction}`
}

/** Cell holding one look direction: directions 0-7 on row 9, 8-15 on row 10. */
export function codexPetLookCell(direction: number): { row: number; startColumn: number } {
  const normalized =
    ((direction % CODEX_PET_LOOK_DIRECTION_COUNT) + CODEX_PET_LOOK_DIRECTION_COUNT) %
    CODEX_PET_LOOK_DIRECTION_COUNT
  return {
    row: CODEX_PET_LOOK_FIRST_ROW + Math.floor(normalized / CODEX_PET_LOOK_DIRECTIONS_PER_ROW),
    startColumn: normalized % CODEX_PET_LOOK_DIRECTIONS_PER_ROW
  }
}

export const CODEX_PET_LOOK_ANIMATIONS: Record<string, SpriteAnimation> = Object.fromEntries(
  Array.from({ length: CODEX_PET_LOOK_DIRECTION_COUNT }, (_, direction) => [
    codexPetLookAnimationName(direction),
    { ...codexPetLookCell(direction), frames: 1 }
  ])
)

/** Look rows exist only on 11-row sheets; derive support from the sheet, not spriteVersionNumber. */
export function hasCodexPetLookRows(rows: number, columns: number): boolean {
  return rows >= CODEX_PET_LOOK_FIRST_ROW + 2 && columns >= CODEX_PET_LOOK_DIRECTIONS_PER_ROW
}

function matchesPreset(anim: SpriteAnimation | undefined, preset: SpriteAnimation): boolean {
  // Guard untrusted animation entries so corrupt persisted data cannot throw during render.
  return (
    !!anim &&
    anim.row === preset.row &&
    anim.frames === preset.frames &&
    (anim.startColumn ?? 0) === (preset.startColumn ?? 0)
  )
}

/** True when the nine base animations match the Codex layout (durations may differ). */
export function isCodexPetBaseAnimations(
  animations: Record<string, SpriteAnimation> | undefined
): boolean {
  return (
    !!animations &&
    Object.entries(CODEX_PET_ANIMATIONS).every(([name, preset]) =>
      matchesPreset(animations[name], preset)
    )
  )
}

/** Add missing v2 look stills to a Codex-base layout; author-defined look entries win. */
export function withCodexPetLookAnimations(
  animations: Record<string, SpriteAnimation> | undefined,
  rows: number,
  columns: number
): Record<string, SpriteAnimation> | undefined {
  if (!animations || !hasCodexPetLookRows(rows, columns) || !isCodexPetBaseAnimations(animations)) {
    return animations
  }
  let result = animations
  for (const [name, look] of Object.entries(CODEX_PET_LOOK_ANIMATIONS)) {
    if (result[name] === undefined) {
      if (result === animations) {
        result = { ...animations }
      }
      result[name] = look
    }
  }
  return result
}

/** Bake explicit fps as durations (preferred by SpriteFrame), honoring uniform timing while distinguishing these bundles from legacy no-duration fingerprints. */
export function codexAnimationsAtUniformFps(fps: number): Record<string, SpriteAnimation> {
  const frameMs = 1000 / fps
  return Object.fromEntries(
    Object.entries(CODEX_PET_ANIMATIONS).map(([name, { row, frames, startColumn }]) => [
      name,
      {
        row,
        frames,
        ...(startColumn === undefined ? {} : { startColumn }),
        frameDurationsMs: Array.from({ length: frames }, () => frameMs)
      }
    ])
  )
}

/** Full Codex defaults for a known sheet shape: base nine rows, plus look stills on v2 sheets. */
export function codexPetAnimationsForRows(
  rows: number,
  columns: number,
  fps?: number
): Record<string, SpriteAnimation> {
  const base = fps === undefined ? { ...CODEX_PET_ANIMATIONS } : codexAnimationsAtUniformFps(fps)
  return withCodexPetLookAnimations(base, rows, columns) ?? base
}

export type CustomPetSprite = NonNullable<CustomPet['sprite']>

/** Match the complete legacy 192x208, 8-wide, flat-8fps, idle-default nine-animation fingerprint without durations; avoid retiming hand-authored lookalikes. Own durations opt out. Ignore row count/sheet height so 11-row v2 sheets still upgrade. */
function isLegacyCodexSprite(sprite: CustomPetSprite): boolean {
  const animations = sprite.animations
  if (
    !animations ||
    sprite.fps !== CODEX_PET_DEFAULT_FPS ||
    sprite.frameWidth !== CODEX_PET_FRAME.width ||
    sprite.frameHeight !== CODEX_PET_FRAME.height ||
    sprite.columns !== CODEX_PET_DEFAULT_COLUMNS ||
    sprite.defaultAnimation !== CODEX_PET_DEFAULT_ANIMATION
  ) {
    return false
  }
  const baseNames = Object.keys(CODEX_PET_ANIMATIONS)
  const lookNames = Object.keys(CODEX_PET_LOOK_ANIMATIONS)
  const names = Object.keys(animations)
  const lookCount = names.filter((name) => Object.hasOwn(CODEX_PET_LOOK_ANIMATIONS, name)).length
  // Legacy sprites carry the base nine, or all sixteen look stills alongside them.
  if (
    names.length !== baseNames.length + lookCount ||
    (lookCount !== 0 && lookCount !== lookNames.length)
  ) {
    return false
  }
  return names.every((name) => {
    const anim = animations[name]
    const preset = CODEX_PET_ANIMATIONS[name] ?? CODEX_PET_LOOK_ANIMATIONS[name]
    return !!preset && matchesPreset(anim, preset) && anim.frameDurationsMs === undefined
  })
}

/** Upgrade legacy flat-8fps imports at render time only; never rewrite persisted data, preserving downgrade reversibility. */
export function applyCodexSpriteTimingDefaults(sprite: CustomPetSprite): CustomPetSprite {
  const animations = isLegacyCodexSprite(sprite) ? { ...CODEX_PET_ANIMATIONS } : sprite.animations
  if (!animations) {
    return sprite
  }
  // Already-imported v2 sprites predate look entries; add them from the sheet shape without persisting.
  const withLook = withCodexPetLookAnimations(animations, sprite.rows, sprite.columns)
  return withLook === sprite.animations ? sprite : { ...sprite, animations: withLook }
}

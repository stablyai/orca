import {
  MOTION_EASINGS,
  MOTION_MID_OFFSET_LIMITS,
  MOTION_OPACITY_LIMITS,
  MOTION_SCALE_LIMITS,
  isMotionDecorativeColor,
  isMotionTokenColor,
  type MotionEasing,
  type MotionEffectParseResult,
  type MotionParseStrictness,
  type MotionPair,
  type MotionStretchSpec,
  type NumericRange
} from './motion-effect-types'

const STRETCH_KEYS = ['min', 'max', 'midOffset', 'midScale'] as const
const PAIR_KEYS = ['from', 'to'] as const

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function fail<T>(error: string): MotionEffectParseResult<T> {
  return { ok: false, error }
}

export function findUnknownKey(
  record: Record<string, unknown>,
  allowed: readonly string[],
  strictness: MotionParseStrictness,
  path: string
): string | null {
  if (strictness !== 'strict') {
    return null
  }
  const allowedSet = new Set(allowed)
  for (const key of Object.keys(record)) {
    if (!allowedSet.has(key)) {
      return `${path}.${key} is not supported`
    }
  }
  return null
}

export function readOptionalNumber(
  raw: unknown,
  limits: NumericRange,
  strictness: MotionParseStrictness,
  path: string
): MotionEffectParseResult<number | undefined> {
  if (raw === undefined) {
    return { ok: true, value: undefined }
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return strictness === 'strict'
      ? fail(`${path} must be a finite number`)
      : { ok: true, value: undefined }
  }
  if (raw < limits.min || raw > limits.max) {
    return strictness === 'strict'
      ? fail(`${path} must be between ${limits.min} and ${limits.max}`)
      : { ok: true, value: Math.min(limits.max, Math.max(limits.min, raw)) }
  }
  return { ok: true, value: raw }
}

export function readNumber(
  raw: unknown,
  limits: NumericRange,
  strictness: MotionParseStrictness,
  path: string,
  fallback: number
): MotionEffectParseResult<number> {
  const parsed = readOptionalNumber(raw, limits, strictness, path)
  if (!parsed.ok) {
    return parsed
  }
  return { ok: true, value: parsed.value ?? fallback }
}

function isMotionEasing(value: unknown): value is MotionEasing {
  return typeof value === 'string' && MOTION_EASINGS.some((easing) => easing === value)
}

export function readEasing(
  raw: unknown,
  strictness: MotionParseStrictness,
  path: string
): MotionEffectParseResult<MotionEasing> {
  if (raw === undefined) {
    return { ok: true, value: 'out-cubic' }
  }
  if (isMotionEasing(raw)) {
    return { ok: true, value: raw }
  }
  return strictness === 'strict'
    ? fail(`${path} must be one of ${MOTION_EASINGS.join(', ')}`)
    : { ok: true, value: 'out-cubic' }
}

export function readColor(
  raw: unknown,
  strictness: MotionParseStrictness,
  path: string,
  tokenOnly: boolean
): MotionEffectParseResult<string | undefined> {
  if (raw === undefined) {
    return { ok: true, value: undefined }
  }
  if (tokenOnly) {
    if (isMotionTokenColor(raw)) {
      return { ok: true, value: raw }
    }
  } else if (isMotionDecorativeColor(raw)) {
    return { ok: true, value: raw }
  }
  return strictness === 'strict'
    ? fail(
        `${path} must be ${tokenOnly ? 'a motion theme token' : 'a theme token or a fixed color'}`
      )
    : { ok: true, value: undefined }
}

export function readPair(
  raw: unknown,
  limits: NumericRange,
  strictness: MotionParseStrictness,
  path: string
): MotionEffectParseResult<MotionPair | undefined> {
  if (raw === undefined) {
    return { ok: true, value: undefined }
  }
  if (!isRecord(raw)) {
    return strictness === 'strict'
      ? fail(`${path} must be an object`)
      : { ok: true, value: undefined }
  }
  const unknownKey = findUnknownKey(raw, PAIR_KEYS, strictness, path)
  if (unknownKey) {
    return fail(unknownKey)
  }
  const from = readNumber(raw.from, limits, strictness, `${path}.from`, 1)
  if (!from.ok) {
    return from
  }
  const to = readNumber(raw.to, limits, strictness, `${path}.to`, 1)
  if (!to.ok) {
    return to
  }
  return { ok: true, value: { from: from.value, to: to.value } }
}

export function readStretch(
  raw: unknown,
  strictness: MotionParseStrictness,
  path: string
): MotionEffectParseResult<MotionStretchSpec | undefined> {
  if (raw === undefined) {
    return { ok: true, value: undefined }
  }
  if (!isRecord(raw)) {
    return strictness === 'strict'
      ? fail(`${path} must be an object`)
      : { ok: true, value: undefined }
  }
  const unknownKey = findUnknownKey(raw, STRETCH_KEYS, strictness, path)
  if (unknownKey) {
    return fail(unknownKey)
  }
  const min = readNumber(raw.min, MOTION_SCALE_LIMITS, strictness, `${path}.min`, 1)
  if (!min.ok) {
    return min
  }
  const max = readNumber(raw.max, MOTION_SCALE_LIMITS, strictness, `${path}.max`, 1)
  if (!max.ok) {
    return max
  }
  const midOffset = readNumber(
    raw.midOffset,
    MOTION_MID_OFFSET_LIMITS,
    strictness,
    `${path}.midOffset`,
    0.62
  )
  if (!midOffset.ok) {
    return midOffset
  }
  const midScale = readNumber(
    raw.midScale,
    MOTION_SCALE_LIMITS,
    strictness,
    `${path}.midScale`,
    0.96
  )
  if (!midScale.ok) {
    return midScale
  }
  if (min.value > max.value) {
    if (strictness === 'strict') {
      return fail(`${path}.min must not exceed ${path}.max`)
    }
    return {
      ok: true,
      value: {
        min: min.value,
        max: min.value,
        midOffset: midOffset.value,
        midScale: midScale.value
      }
    }
  }
  return {
    ok: true,
    value: { min: min.value, max: max.value, midOffset: midOffset.value, midScale: midScale.value }
  }
}

export function readOpacityPair(
  raw: unknown,
  strictness: MotionParseStrictness,
  path: string
): MotionEffectParseResult<{ fromOpacity: number; toOpacity: number } | undefined> {
  if (raw === undefined) {
    return { ok: true, value: undefined }
  }
  if (!isRecord(raw)) {
    return strictness === 'strict'
      ? fail(`${path} must be an object`)
      : { ok: true, value: undefined }
  }
  const unknownKey = findUnknownKey(raw, ['fromOpacity', 'toOpacity'], strictness, path)
  if (unknownKey) {
    return fail(unknownKey)
  }
  const fromOpacity = readNumber(
    raw.fromOpacity,
    MOTION_OPACITY_LIMITS,
    strictness,
    `${path}.fromOpacity`,
    1
  )
  if (!fromOpacity.ok) {
    return fromOpacity
  }
  const toOpacity = readNumber(
    raw.toOpacity,
    MOTION_OPACITY_LIMITS,
    strictness,
    `${path}.toOpacity`,
    1
  )
  if (!toOpacity.ok) {
    return toOpacity
  }
  return { ok: true, value: { fromOpacity: fromOpacity.value, toOpacity: toOpacity.value } }
}

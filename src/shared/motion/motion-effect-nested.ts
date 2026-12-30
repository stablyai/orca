import {
  fail,
  findUnknownKey,
  isRecord,
  readColor,
  readOpacityPair,
  readOptionalNumber,
  readPair
} from './motion-effect-fields'
import {
  MOTION_INDICATOR_RADII,
  MOTION_OPACITY_LIMITS,
  MOTION_SCALE_LIMITS,
  MOTION_SPREAD_PX_LIMITS,
  type MotionEffectKind,
  type MotionEffectParseResult,
  type MotionIconEffect,
  type MotionIndicatorGlow,
  type MotionIndicatorRadius,
  type MotionIndicatorStyle,
  type MotionOpacitySpan,
  type MotionParseStrictness
} from './motion-effect-types'

const BASE_EFFECT_KEYS = ['kind', 'durationMs', 'easing'] as const
const INDICATOR_KEYS = ['fill', 'radius', 'glow', 'fade'] as const
const GLOW_KEYS = ['color', 'spreadPx', 'opacity'] as const
const ICON_KEYS = ['scale', 'opacity'] as const

function isMotionIndicatorRadius(value: unknown): value is MotionIndicatorRadius {
  return typeof value === 'string' && MOTION_INDICATOR_RADII.some((radius) => radius === value)
}

function readIndicatorGlow(
  raw: unknown,
  strictness: MotionParseStrictness,
  path: string
): MotionEffectParseResult<MotionIndicatorGlow | undefined> {
  if (raw === undefined) {
    return { ok: true, value: undefined }
  }
  if (!isRecord(raw)) {
    return strictness === 'strict'
      ? fail(`${path} must be an object`)
      : { ok: true, value: undefined }
  }
  const unknownKey = findUnknownKey(raw, GLOW_KEYS, strictness, path)
  if (unknownKey) {
    return fail(unknownKey)
  }
  const color = readColor(raw.color, strictness, `${path}.color`, false)
  if (!color.ok) {
    return color
  }
  const spreadPx = readOptionalNumber(
    raw.spreadPx,
    MOTION_SPREAD_PX_LIMITS,
    strictness,
    `${path}.spreadPx`
  )
  if (!spreadPx.ok) {
    return spreadPx
  }
  const opacity = readOptionalNumber(
    raw.opacity,
    MOTION_OPACITY_LIMITS,
    strictness,
    `${path}.opacity`
  )
  if (!opacity.ok) {
    return opacity
  }
  return {
    ok: true,
    value: {
      ...(color.value !== undefined ? { color: color.value } : {}),
      ...(spreadPx.value !== undefined ? { spreadPx: spreadPx.value } : {}),
      ...(opacity.value !== undefined ? { opacity: opacity.value } : {})
    }
  }
}

export function readIndicator(
  raw: unknown,
  strictness: MotionParseStrictness,
  path: string
): MotionEffectParseResult<MotionIndicatorStyle | undefined> {
  if (raw === undefined) {
    return { ok: true, value: undefined }
  }
  if (!isRecord(raw)) {
    return strictness === 'strict'
      ? fail(`${path} must be an object`)
      : { ok: true, value: undefined }
  }
  const unknownKey = findUnknownKey(raw, INDICATOR_KEYS, strictness, path)
  if (unknownKey) {
    return fail(unknownKey)
  }
  const fill = readColor(raw.fill, strictness, `${path}.fill`, true)
  if (!fill.ok) {
    return fill
  }
  let radius: MotionIndicatorRadius | undefined
  if (raw.radius !== undefined) {
    if (isMotionIndicatorRadius(raw.radius)) {
      radius = raw.radius
    } else if (strictness === 'strict') {
      return fail(`${path}.radius must be one of ${MOTION_INDICATOR_RADII.join(', ')}`)
    }
  }
  const glow = readIndicatorGlow(raw.glow, strictness, `${path}.glow`)
  if (!glow.ok) {
    return glow
  }
  const fade: MotionEffectParseResult<MotionOpacitySpan | undefined> = readOpacityPair(
    raw.fade,
    strictness,
    `${path}.fade`
  )
  if (!fade.ok) {
    return fade
  }
  const indicator: MotionIndicatorStyle = {
    ...(fill.value !== undefined ? { fill: fill.value } : {}),
    ...(radius !== undefined ? { radius } : {}),
    ...(glow.value !== undefined ? { glow: glow.value } : {}),
    ...(fade.value !== undefined ? { fade: fade.value } : {})
  }
  return { ok: true, value: Object.keys(indicator).length > 0 ? indicator : undefined }
}

export function readIcon(
  raw: unknown,
  strictness: MotionParseStrictness,
  path: string
): MotionEffectParseResult<MotionIconEffect | undefined> {
  if (raw === undefined) {
    return { ok: true, value: undefined }
  }
  if (!isRecord(raw)) {
    return strictness === 'strict'
      ? fail(`${path} must be an object`)
      : { ok: true, value: undefined }
  }
  const unknownKey = findUnknownKey(raw, ICON_KEYS, strictness, path)
  if (unknownKey) {
    return fail(unknownKey)
  }
  const scale = readPair(raw.scale, MOTION_SCALE_LIMITS, strictness, `${path}.scale`)
  if (!scale.ok) {
    return scale
  }
  const opacity = readPair(raw.opacity, MOTION_OPACITY_LIMITS, strictness, `${path}.opacity`)
  if (!opacity.ok) {
    return opacity
  }
  const icon: MotionIconEffect = {
    ...(scale.value !== undefined ? { scale: scale.value } : {}),
    ...(opacity.value !== undefined ? { opacity: opacity.value } : {})
  }
  return { ok: true, value: Object.keys(icon).length > 0 ? icon : undefined }
}

export function allowedEffectKeys(kind: MotionEffectKind): readonly string[] {
  if (kind === 'slide-magnetic') {
    return [...BASE_EFFECT_KEYS, 'stretch', 'indicator', 'icon']
  }
  if (kind === 'fade') {
    return [...BASE_EFFECT_KEYS, 'fromOpacity', 'toOpacity']
  }
  if (kind === 'scale') {
    return [...BASE_EFFECT_KEYS, 'fromScale', 'toScale', 'opacity']
  }
  if (kind === 'press-scale') {
    return [...BASE_EFFECT_KEYS, 'scale']
  }
  // glow and hover-glow share the same decorative parameters.
  return [...BASE_EFFECT_KEYS, 'color', 'opacity', 'spreadPx']
}

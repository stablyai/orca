import {
  fail,
  findUnknownKey,
  isRecord,
  readColor,
  readEasing,
  readNumber,
  readOptionalNumber,
  readStretch
} from './motion-effect-fields'
import { allowedEffectKeys, readIcon, readIndicator } from './motion-effect-nested'
import {
  EFFECT_KINDS_BY_EVENT,
  MOTION_DURATION_MS_LIMITS,
  MOTION_OPACITY_LIMITS,
  MOTION_PRESS_SCALE_LIMITS,
  MOTION_SCALE_LIMITS,
  MOTION_SPREAD_PX_LIMITS,
  type MotionEffect,
  type MotionEffectParseResult,
  type MotionEventKind,
  type MotionHoverEffect,
  type MotionParseStrictness,
  type MotionPressEffect,
  type MotionSwitchEffect
} from './motion-effect-types'

const DEFAULT_DURATION_MS: Record<MotionEventKind, number> = {
  switch: 320,
  press: 90,
  hover: 120
}

export function parseMotionEffect(
  eventKind: 'switch',
  raw: unknown,
  strictness?: MotionParseStrictness
): MotionEffectParseResult<MotionSwitchEffect>
export function parseMotionEffect(
  eventKind: 'press',
  raw: unknown,
  strictness?: MotionParseStrictness
): MotionEffectParseResult<MotionPressEffect>
export function parseMotionEffect(
  eventKind: 'hover',
  raw: unknown,
  strictness?: MotionParseStrictness
): MotionEffectParseResult<MotionHoverEffect>
export function parseMotionEffect(
  eventKind: MotionEventKind,
  raw: unknown,
  strictness?: MotionParseStrictness
): MotionEffectParseResult<MotionEffect>
export function parseMotionEffect(
  eventKind: MotionEventKind,
  raw: unknown,
  strictness: MotionParseStrictness = 'tolerant'
): MotionEffectParseResult<MotionEffect> {
  if (!isRecord(raw)) {
    return fail(`${eventKind} effect must be an object`)
  }
  const allowedKinds = EFFECT_KINDS_BY_EVENT[eventKind]
  const rawKind = raw.kind
  const kind =
    typeof rawKind === 'string'
      ? allowedKinds.find((allowedKind) => allowedKind === rawKind)
      : undefined
  if (kind === undefined) {
    return fail(`${eventKind}.kind must be one of ${allowedKinds.join(', ')}`)
  }
  const unknownKey = findUnknownKey(raw, allowedEffectKeys(kind), strictness, `${eventKind} effect`)
  if (unknownKey) {
    return fail(unknownKey)
  }
  const duration = readNumber(
    raw.durationMs,
    MOTION_DURATION_MS_LIMITS,
    strictness,
    `${eventKind}.durationMs`,
    DEFAULT_DURATION_MS[eventKind]
  )
  if (!duration.ok) {
    return duration
  }
  const easing = readEasing(raw.easing, strictness, `${eventKind}.easing`)
  if (!easing.ok) {
    return easing
  }
  const base = { durationMs: duration.value, easing: easing.value }
  if (kind === 'slide-magnetic') {
    const stretch = readStretch(raw.stretch, strictness, `${eventKind}.stretch`)
    if (!stretch.ok) {
      return stretch
    }
    const indicator = readIndicator(raw.indicator, strictness, `${eventKind}.indicator`)
    if (!indicator.ok) {
      return indicator
    }
    const icon = readIcon(raw.icon, strictness, `${eventKind}.icon`)
    if (!icon.ok) {
      return icon
    }
    return {
      ok: true,
      value: {
        kind,
        ...base,
        ...(stretch.value !== undefined ? { stretch: stretch.value } : {}),
        ...(indicator.value !== undefined ? { indicator: indicator.value } : {}),
        ...(icon.value !== undefined ? { icon: icon.value } : {})
      }
    }
  }
  if (kind === 'fade') {
    const fromOpacity = readOptionalNumber(
      raw.fromOpacity,
      MOTION_OPACITY_LIMITS,
      strictness,
      `${eventKind}.fromOpacity`
    )
    if (!fromOpacity.ok) {
      return fromOpacity
    }
    const toOpacity = readOptionalNumber(
      raw.toOpacity,
      MOTION_OPACITY_LIMITS,
      strictness,
      `${eventKind}.toOpacity`
    )
    if (!toOpacity.ok) {
      return toOpacity
    }
    return {
      ok: true,
      value: {
        kind,
        ...base,
        ...(fromOpacity.value !== undefined ? { fromOpacity: fromOpacity.value } : {}),
        ...(toOpacity.value !== undefined ? { toOpacity: toOpacity.value } : {})
      }
    }
  }
  if (kind === 'scale') {
    const fromScale = readOptionalNumber(
      raw.fromScale,
      MOTION_SCALE_LIMITS,
      strictness,
      `${eventKind}.fromScale`
    )
    if (!fromScale.ok) {
      return fromScale
    }
    const toScale = readOptionalNumber(
      raw.toScale,
      MOTION_SCALE_LIMITS,
      strictness,
      `${eventKind}.toScale`
    )
    if (!toScale.ok) {
      return toScale
    }
    const opacity = readOptionalNumber(
      raw.opacity,
      MOTION_OPACITY_LIMITS,
      strictness,
      `${eventKind}.opacity`
    )
    if (!opacity.ok) {
      return opacity
    }
    return {
      ok: true,
      value: {
        kind,
        ...base,
        ...(fromScale.value !== undefined ? { fromScale: fromScale.value } : {}),
        ...(toScale.value !== undefined ? { toScale: toScale.value } : {}),
        ...(opacity.value !== undefined ? { opacity: opacity.value } : {})
      }
    }
  }
  if (kind === 'press-scale') {
    const scale = readNumber(
      raw.scale,
      MOTION_PRESS_SCALE_LIMITS,
      strictness,
      `${eventKind}.scale`,
      0.97
    )
    if (!scale.ok) {
      return scale
    }
    return { ok: true, value: { kind, ...base, scale: scale.value } }
  }
  const color = readColor(raw.color, strictness, `${eventKind}.color`, false)
  if (!color.ok) {
    return color
  }
  const opacity = readOptionalNumber(
    raw.opacity,
    MOTION_OPACITY_LIMITS,
    strictness,
    `${eventKind}.opacity`
  )
  if (!opacity.ok) {
    return opacity
  }
  const spreadPx = readOptionalNumber(
    raw.spreadPx,
    MOTION_SPREAD_PX_LIMITS,
    strictness,
    `${eventKind}.spreadPx`
  )
  if (!spreadPx.ok) {
    return spreadPx
  }
  return {
    ok: true,
    value: {
      kind: kind === 'hover-glow' ? 'hover-glow' : 'glow',
      ...base,
      ...(color.value !== undefined ? { color: color.value } : {}),
      ...(opacity.value !== undefined ? { opacity: opacity.value } : {}),
      ...(spreadPx.value !== undefined ? { spreadPx: spreadPx.value } : {})
    }
  }
}

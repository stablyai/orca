import { isPaintableThemeColorValue } from '../theme/theme-color-value-policy'

export const MOTION_EVENT_KINDS = ['switch', 'press', 'hover'] as const
export type MotionEventKind = (typeof MOTION_EVENT_KINDS)[number]

export const MOTION_EASINGS = ['linear', 'standard', 'out-cubic', 'in-out'] as const
export type MotionEasing = (typeof MOTION_EASINGS)[number]

export const MOTION_EASING_CSS: Record<MotionEasing, string> = {
  linear: 'linear',
  standard: 'cubic-bezier(0.2, 0, 0, 1)',
  'out-cubic': 'cubic-bezier(0.22, 1, 0.36, 1)',
  'in-out': 'cubic-bezier(0.4, 0, 0.2, 1)'
}

export const MOTION_COLOR_TOKENS = [
  '--color-pill-active-bg',
  '--color-pill-bg',
  '--color-pill-hover-bg',
  '--color-tab-active-foreground',
  '--tab-active',
  '--foreground',
  '--color-foreground',
  '--accent',
  '--color-accent',
  '--color-accent-foreground'
] as const
const MOTION_COLOR_TOKEN_SET = new Set<string>(MOTION_COLOR_TOKENS)

export type MotionColor = string

export type NumericRange = { min: number; max: number }

export const MOTION_DURATION_MS_LIMITS: NumericRange = { min: 0, max: 1000 }
export const MOTION_OPACITY_LIMITS: NumericRange = { min: 0, max: 1 }
export const MOTION_SCALE_LIMITS: NumericRange = { min: 0.5, max: 1.15 }
export const MOTION_PRESS_SCALE_LIMITS: NumericRange = { min: 0.85, max: 1 }
export const MOTION_MID_OFFSET_LIMITS: NumericRange = { min: 0, max: 1 }
export const MOTION_SPREAD_PX_LIMITS: NumericRange = { min: 0, max: 32 }

export const MOTION_INDICATOR_RADII = ['sm', 'md', 'lg'] as const
export type MotionIndicatorRadius = (typeof MOTION_INDICATOR_RADII)[number]

export type MotionStretchSpec = {
  min: number
  max: number
  midOffset: number
  midScale: number
}

export type MotionPair = { from: number; to: number }
export type MotionOpacitySpan = { fromOpacity: number; toOpacity: number }

export type MotionIndicatorGlow = {
  color?: MotionColor
  spreadPx?: number
  opacity?: number
}

export type MotionIndicatorStyle = {
  fill?: MotionColor
  radius?: MotionIndicatorRadius
  glow?: MotionIndicatorGlow
  fade?: MotionOpacitySpan
}

export type MotionIconEffect = {
  scale?: MotionPair
  opacity?: MotionPair
}

export type MotionSlideMagneticEffect = {
  kind: 'slide-magnetic'
  durationMs: number
  easing: MotionEasing
  stretch?: MotionStretchSpec
  indicator?: MotionIndicatorStyle
  icon?: MotionIconEffect
}

export type MotionFadeEffect = {
  kind: 'fade'
  durationMs: number
  easing: MotionEasing
  fromOpacity?: number
  toOpacity?: number
}

export type MotionScaleEffect = {
  kind: 'scale'
  durationMs: number
  easing: MotionEasing
  fromScale?: number
  toScale?: number
  opacity?: number
}

export type MotionGlowEffect = {
  kind: 'glow' | 'hover-glow'
  durationMs: number
  easing: MotionEasing
  color?: MotionColor
  opacity?: number
  spreadPx?: number
}

export type MotionPressEffect = {
  kind: 'press-scale'
  scale: number
  durationMs: number
  easing: MotionEasing
}

export type MotionSwitchEffect =
  | MotionSlideMagneticEffect
  | MotionFadeEffect
  | MotionScaleEffect
  | MotionGlowEffect

export type MotionHoverEffect = MotionGlowEffect
export type MotionEffect = MotionSwitchEffect | MotionPressEffect | MotionHoverEffect

export type MotionParseStrictness = 'strict' | 'tolerant'

export type MotionEffectParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

export const MOTION_EFFECT_KINDS = [
  'slide-magnetic',
  'fade',
  'scale',
  'glow',
  'press-scale',
  'hover-glow'
] as const
export type MotionEffectKind = (typeof MOTION_EFFECT_KINDS)[number]

const SWITCH_EFFECT_KINDS: readonly MotionEffectKind[] = ['slide-magnetic', 'fade', 'scale', 'glow']
const PRESS_EFFECT_KINDS: readonly MotionEffectKind[] = ['press-scale']
const HOVER_EFFECT_KINDS: readonly MotionEffectKind[] = ['glow', 'hover-glow']

export const EFFECT_KINDS_BY_EVENT: Record<MotionEventKind, readonly MotionEffectKind[]> = {
  switch: SWITCH_EFFECT_KINDS,
  press: PRESS_EFFECT_KINDS,
  hover: HOVER_EFFECT_KINDS
}

export function isMotionTokenColor(value: unknown): value is `token:--${string}` {
  return (
    typeof value === 'string' &&
    value.startsWith('token:') &&
    MOTION_COLOR_TOKEN_SET.has(value.slice('token:'.length))
  )
}

export function isMotionDecorativeColor(value: unknown): value is string {
  return (
    isMotionTokenColor(value) || (typeof value === 'string' && isPaintableThemeColorValue(value))
  )
}

import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const TAB_COLOR_PRESETS = [
  '#3b82f6',
  '#a855f7',
  '#ec4899',
  '#ef4444',
  '#f97316',
  '#eab308',
  '#22c55e',
  '#14b8a6',
  '#9ca3af'
] as const

const STRICT_HEX_TAB_COLOR_PATTERN = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/
const BARE_HEX_TAB_COLOR_PATTERN = /^([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/

/** Strict validation and normalization for persisted/RPC/render tab colors (`#rgb` or `#rrggbb` -> lowercase `#rrggbb`). */
export function normalizeTabColor(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  const match = value.match(STRICT_HEX_TAB_COLOR_PATTERN)
  if (!match) {
    return null
  }
  const rawHex = match[1].toLowerCase()
  const hex =
    rawHex.length === 3
      ? `${rawHex[0]}${rawHex[0]}${rawHex[1]}${rawHex[1]}${rawHex[2]}${rawHex[2]}`
      : rawHex
  return `#${hex}`
}

/** Parses user-typed hex input (trims whitespace and accepts an optional leading `#`). */
export function parseTabColorInput(value: string): string | null {
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return null
  }
  const candidate = BARE_HEX_TAB_COLOR_PATTERN.test(trimmed) ? `#${trimmed}` : trimmed
  return normalizeTabColor(candidate)
}

export const TabColorSchema = lazyZodSchema(() =>
  z.string().transform((value, ctx) => {
    const normalized = normalizeTabColor(value)
    if (normalized === null) {
      ctx.addIssue({ code: 'custom', message: 'Invalid hex tab color' })
      return z.NEVER
    }
    return normalized
  })
)

/** Bot default tab color update: valid hex sets it, while `null` or `""` clears it. */
export const BotTabColorUpdateSchema = lazyZodSchema(() =>
  z.union([z.null(), z.string()]).transform((value, ctx) => {
    if (value === null || value === '') {
      return null
    }
    const normalized = normalizeTabColor(value)
    if (normalized === null) {
      ctx.addIssue({ code: 'custom', message: 'Invalid hex tab color' })
      return z.NEVER
    }
    return normalized
  })
)

type TabColorSource = 'tab' | 'bot' | 'theme'

type ResolvedTabColor = {
  color: string | undefined
  source: TabColorSource
}

/** Exact render precedence: explicit tab color > bot default `tabColor` > theme tokens. */
export function resolveEffectiveTabColor(
  explicitTabColor: string | null | undefined,
  botDefaultTabColor?: string | null | undefined
): ResolvedTabColor {
  const explicit = normalizeTabColor(explicitTabColor)
  if (explicit !== null) {
    return { color: explicit, source: 'tab' }
  }
  const inherited = normalizeTabColor(botDefaultTabColor)
  if (inherited !== null) {
    return { color: inherited, source: 'bot' }
  }
  return { color: undefined, source: 'theme' }
}

function srgbChannelLuminance(hexPair: string): number {
  const channel = Number.parseInt(hexPair, 16) / 255
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
}

function hexRelativeLuminance(hex: string): number {
  const r = srgbChannelLuminance(hex.slice(1, 3))
  const g = srgbChannelLuminance(hex.slice(3, 5))
  const b = srgbChannelLuminance(hex.slice(5, 7))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

type TabColorPresentation = {
  hex: string
  contrastTone: 'dark' | 'light'
  dotBorderColor: string | undefined
  dotStyle: { backgroundColor: string; boxShadow?: string }
}

/** Validates any hex color and derives contrast-safe swatch/dot styling for light and dark themes. */
export function resolveTabColorPresentation(color: unknown): TabColorPresentation | null {
  const hex = normalizeTabColor(color)
  if (hex === null) {
    return null
  }
  const luminance = hexRelativeLuminance(hex)
  const contrastTone = luminance > 0.179 ? 'dark' : 'light'
  const dotBorderColor =
    luminance > 0.72
      ? 'rgba(0, 0, 0, 0.26)'
      : luminance < 0.08
        ? 'rgba(255, 255, 255, 0.3)'
        : undefined
  return {
    hex,
    contrastTone,
    dotBorderColor,
    dotStyle: dotBorderColor
      ? { backgroundColor: hex, boxShadow: `inset 0 0 0 1px ${dotBorderColor}` }
      : { backgroundColor: hex }
  }
}

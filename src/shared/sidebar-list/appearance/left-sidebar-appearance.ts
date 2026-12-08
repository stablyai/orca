import { HEX_COLOR_RE } from '../../color/color-validation'
import type { LeftSidebarAppearanceMode } from '../../ui-chrome/ui-chrome-types'

export type LeftSidebarAppearanceSettings = {
  /** Controls the left sidebar surface without changing terminal brightness. */
  leftSidebarAppearanceMode: LeftSidebarAppearanceMode
  leftSidebarFontSize?: number
  leftSidebarTintColor?: string
  leftSidebarTintOpacity?: number
}

export const DEFAULT_LEFT_SIDEBAR_FONT_SIZE = 13
export const MIN_LEFT_SIDEBAR_FONT_SIZE = 10
export const MAX_LEFT_SIDEBAR_FONT_SIZE = 18

export function normalizeLeftSidebarFontSize(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_LEFT_SIDEBAR_FONT_SIZE
  }
  return Math.min(
    MAX_LEFT_SIDEBAR_FONT_SIZE,
    Math.max(MIN_LEFT_SIDEBAR_FONT_SIZE, Math.round(value))
  )
}

export function leftSidebarRowScale(fontSize: number | undefined): number {
  return normalizeLeftSidebarFontSize(fontSize) / DEFAULT_LEFT_SIDEBAR_FONT_SIZE
}

export const DEFAULT_LEFT_SIDEBAR_TINT_COLOR = '#18181b'
export const DEFAULT_LEFT_SIDEBAR_TINT_OPACITY = 0.08
export const MAX_LEFT_SIDEBAR_TINT_OPACITY = 0.35

export const DEFAULT_LEFT_SIDEBAR_APPEARANCE = {
  leftSidebarAppearanceMode: 'default',
  leftSidebarFontSize: DEFAULT_LEFT_SIDEBAR_FONT_SIZE,
  leftSidebarTintColor: DEFAULT_LEFT_SIDEBAR_TINT_COLOR,
  leftSidebarTintOpacity: DEFAULT_LEFT_SIDEBAR_TINT_OPACITY
} satisfies LeftSidebarAppearanceSettings

export function normalizeLeftSidebarTintColor(value: unknown): string {
  if (typeof value !== 'string') {
    return DEFAULT_LEFT_SIDEBAR_TINT_COLOR
  }
  const trimmed = value.trim()
  if (!trimmed || !HEX_COLOR_RE.test(trimmed)) {
    return DEFAULT_LEFT_SIDEBAR_TINT_COLOR
  }
  return trimmed.startsWith('#') ? trimmed : `#${trimmed}`
}

export function normalizeLeftSidebarTintOpacity(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_LEFT_SIDEBAR_TINT_OPACITY
  }
  return Math.min(MAX_LEFT_SIDEBAR_TINT_OPACITY, Math.max(0, value))
}

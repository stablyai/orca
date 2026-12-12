import { HEX_COLOR_RE } from '../../color/color-validation'

export const DEFAULT_LEFT_SIDEBAR_TINT_COLOR = '#18181b'
export const DEFAULT_LEFT_SIDEBAR_TINT_OPACITY = 0.08
export const MAX_LEFT_SIDEBAR_TINT_OPACITY = 0.35

export const DEFAULT_LEFT_SIDEBAR_SETTINGS = {
  leftSidebarPlacement: 'left' as const,
  leftSidebarAppearanceMode: 'default' as const,
  leftSidebarTintColor: DEFAULT_LEFT_SIDEBAR_TINT_COLOR,
  leftSidebarTintOpacity: DEFAULT_LEFT_SIDEBAR_TINT_OPACITY
}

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

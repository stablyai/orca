export const TAB_COLOR_PRESETS = {
  blue: '#3b82f6',
  purple: '#a855f7',
  pink: '#ec4899',
  red: '#ef4444',
  orange: '#f97316',
  yellow: '#eab308',
  green: '#22c55e',
  teal: '#14b8a6',
  gray: '#9ca3af'
} as const

export type TabColorPresetName = keyof typeof TAB_COLOR_PRESETS

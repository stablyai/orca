export type DashboardAppTheme = { anchorId: string; themeId: string }

function isAppThemeId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 256 && /^plugin:[\w.-]+\/[\w.-]+$/.test(value)
}

export function isDashboardAppTheme(value: unknown): value is DashboardAppTheme {
  return (
    typeof value === 'object' &&
    value !== null &&
    'anchorId' in value &&
    'themeId' in value &&
    isAppThemeId(value.anchorId) &&
    isAppThemeId(value.themeId)
  )
}

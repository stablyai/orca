export const MAIN_WINDOW_APP_VIEWS = [
  'settings',
  'tasks',
  'automations',
  'skills',
  'artifacts',
  'mobile',
  'plugins',
  'activity'
] as const

export type MainWindowAppView = (typeof MAIN_WINDOW_APP_VIEWS)[number]

export type OpenInMainWindowRequest = {
  readonly view: MainWindowAppView
  readonly settingsTarget?: unknown
}

const MAIN_WINDOW_APP_VIEW_SET: ReadonlySet<string> = new Set(MAIN_WINDOW_APP_VIEWS)

export function isMainWindowAppView(value: unknown): value is MainWindowAppView {
  return typeof value === 'string' && MAIN_WINDOW_APP_VIEW_SET.has(value)
}

export function parseOpenInMainWindowRequest(raw: unknown): OpenInMainWindowRequest | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || !('view' in raw)) {
    return null
  }
  const view: unknown = raw.view
  if (!isMainWindowAppView(view)) {
    return null
  }
  const settingsTarget: unknown = 'settingsTarget' in raw ? raw.settingsTarget : undefined
  return settingsTarget !== undefined ? { view, settingsTarget } : { view }
}

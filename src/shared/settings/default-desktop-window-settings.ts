import type { GlobalSettings } from './global-settings-types'

/** Tray, menu-bar and window-frame defaults; each platform acts only on its own. */
export const DEFAULT_DESKTOP_WINDOW_SETTINGS = {
  minimizeToTrayOnClose: false,
  // Why: default-on everywhere so it round-trips across platforms; only darwin acts on it.
  showMenuBarIcon: true,
  showMenuBarAgentPanel: true,
  // Why: opt-in; on Windows a click on the tray icon already brings Orca back.
  showTrayAgentPanel: false,
  linuxTilingWindowMode: false
} satisfies Partial<GlobalSettings>

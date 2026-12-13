import type { GlobalSettings } from './global-settings-types'

export const DEFAULT_TOPO_SETTINGS = {
  terminalThemeDark: 'Topo Dark',
  terminalThemeLight: 'Topo Light',
  topoMcpServers: [],
  reskinDefaultsMigrated: true,
  fanSmartFeedbackPrompts: true
} satisfies Partial<GlobalSettings>

export type PluginChangeEvent = {
  /** True only when declarative contribution catalogs were reconciled. */
  contentPacksChanged: boolean
  requiredPluginFailuresChanged?: boolean
}

/** Main → renderer: a plugin's settings.json changed, so a shown snapshot must be re-read. */
export const PLUGIN_SETTINGS_CHANGED_CHANNEL = 'plugins:settingsChanged'
export type PluginSettingsChangedEvent = { pluginKey: string }

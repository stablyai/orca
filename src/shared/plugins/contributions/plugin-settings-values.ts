import type { PluginJsonValue } from '../workers/plugin-host-api'
import type { PluginSettingContribution } from './plugin-settings-contribution'

/** What Orca's Settings shows under a plugin. */
export type PluginDeclaredSettingsSnapshot = {
  settings: readonly PluginSettingContribution[]
  actions?: readonly { id: string; title: string }[]
  configuredSecrets?: readonly string[]
  /** Every declared setting's current value: the person's, else its default. */
  values: Record<string, PluginJsonValue>
}

/** What declared settings read as before the person sets them. */
export function pluginSettingDefaults(
  settings: Iterable<PluginSettingContribution>
): Record<string, PluginJsonValue> {
  const defaults: Record<string, PluginJsonValue> = {}
  for (const setting of settings) {
    if (setting.default !== undefined) {
      defaults[setting.key] = setting.default
    }
  }
  return defaults
}

export function pluginSettingState(
  field: PluginSettingContribution,
  values: Record<string, PluginJsonValue>
) {
  const matches = (test: PluginSettingContribution['visibleWhen']) =>
    !test || (Object.hasOwn(values, test.key) && values[test.key] === test.equals)
  return {
    visible: matches(field.visibleWhen),
    enabled:
      matches(field.enabledWhen) &&
      (field.dependsOn ?? []).every(
        (key) => Object.hasOwn(values, key) && values[key] != null && values[key] !== ''
      )
  }
}

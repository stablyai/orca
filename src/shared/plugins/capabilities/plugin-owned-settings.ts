import type { GlobalSettings } from '../../settings/global-settings-types'
import {
  normalizePluginThemeSettings,
  type PluginThemeSettingsInput
} from '../appearance/plugin-theme-settings'
import {
  normalizePluginFileTypeSuggestionSettings,
  type PluginFileTypeSuggestionSettingsInput
} from '../contributions/plugin-file-type'
import {
  normalizePluginUpdatePolicySettings,
  type PluginUpdatePolicySettingsInput
} from '../catalog/plugin-update-policy'
import {
  normalizePluginMotionPresetSettings,
  type PluginMotionPresetSettingsInput
} from '../appearance/plugin-motion-settings'

type PluginOwnedSettingsInput = PluginThemeSettingsInput &
  PluginFileTypeSuggestionSettingsInput &
  PluginUpdatePolicySettingsInput &
  PluginMotionPresetSettingsInput

/** Bounds every setting that plugins or plugin UI write; only keys present in `input` return. */
export function normalizePluginOwnedSettings(
  input: PluginOwnedSettingsInput
): Partial<GlobalSettings> {
  return {
    ...normalizePluginThemeSettings(input),
    ...normalizePluginFileTypeSuggestionSettings(input),
    ...normalizePluginUpdatePolicySettings(input),
    ...normalizePluginMotionPresetSettings(input)
  }
}

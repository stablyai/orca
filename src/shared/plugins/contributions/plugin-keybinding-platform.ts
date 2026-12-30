import { getKeybindingPlatform } from '../../keybindings/definitions-support'
import type { KeybindingPlatform } from '../../keybindings/types'

export type PluginKeybindingDefaults = {
  key: string
  platforms?: Partial<Record<KeybindingPlatform, string>>
}

export function resolvePluginKeybinding(
  binding: PluginKeybindingDefaults,
  platform: NodeJS.Platform
): string {
  return binding.platforms?.[getKeybindingPlatform(platform)] ?? binding.key
}

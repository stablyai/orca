import {
  getEffectiveKeybindingsForDefinition,
  keybindingIsActiveInContext
} from '../../keybindings/effective'
import { keybindingMatchesInput } from '../../keybindings/matching'
import type {
  KeybindingDefinition,
  KeybindingInput,
  KeybindingMatchOptions,
  KeybindingOverrides
} from '../../keybindings/types'
import { pluginCommandKeybindingActionId } from './plugin-command-actions'

type PluginChordCommand = {
  pluginKey: string
  id: string
  keybindings: readonly { key: string }[]
}

type PluginCommandDisplay = Pick<KeybindingDefinition, 'title' | 'group' | 'searchKeywords'>

/** One definition shape for matching and Settings, so main and the renderer cannot drift. */
export function createPluginCommandKeybindingDefinition(
  command: PluginChordCommand,
  display: PluginCommandDisplay
): KeybindingDefinition {
  const defaults = command.keybindings.map((keybinding) => keybinding.key)
  return {
    id: pluginCommandKeybindingActionId(command.pluginKey, command.id),
    ...display,
    scope: 'global',
    defaultBindings: { darwin: defaults, linux: defaults, win32: defaults }
  }
}

// Why: matching reads only the id, scope and bindings, never the Settings display fields.
const MATCH_ONLY_DISPLAY: PluginCommandDisplay = { title: '', group: '', searchKeywords: [] }

export function pluginCommandMatchesChord(
  command: PluginChordCommand,
  input: KeybindingInput,
  platform: NodeJS.Platform,
  overrides: KeybindingOverrides | undefined,
  options: KeybindingMatchOptions
): boolean {
  const definition = createPluginCommandKeybindingDefinition(command, MATCH_ONLY_DISPLAY)
  // Why: plugin chords obey the terminal shortcut policy exactly as Orca's own app shortcuts do (#15642).
  return (
    keybindingIsActiveInContext(definition, options) &&
    getEffectiveKeybindingsForDefinition(definition, platform, overrides).some((binding) =>
      keybindingMatchesInput(binding, input, platform)
    )
  )
}

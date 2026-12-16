import { pluginCommandKeybindingActionId } from '../plugins/contributions/plugin-command-actions'
import { isFloatingWorkspaceKeybindingActionId } from '../settings/floating-workspace-cohort'
import type { SearchShortcutPluginOwner } from './search-shortcut-opt-in'

// Kept out of search-shortcut-opt-in so keybinding importers don't load plugin manifest modules.
export function toSearchShortcutPluginOwners(
  commands: readonly {
    pluginKey: string
    id: string
    title: string
    keybindings: readonly { key: string }[]
    handler?: { type: string; action?: string }
  }[],
  floatingWorkspaceShortcutsActive = true
): SearchShortcutPluginOwner[] {
  // Commands without manifest keys still count: an explicit override can assign them Mod+K.
  // Inactive floating aliases run nothing and own no chord, as in main's command registry.
  return commands
    .filter(
      ({ handler }) =>
        floatingWorkspaceShortcutsActive ||
        handler?.type !== 'built-in' ||
        !isFloatingWorkspaceKeybindingActionId(handler.action ?? '')
    )
    .map((command) => ({
      actionId: pluginCommandKeybindingActionId(command.pluginKey, command.id),
      title: command.title,
      defaultBindings: command.keybindings.map((keybinding) => keybinding.key)
    }))
}

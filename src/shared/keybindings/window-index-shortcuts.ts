import { matchKeybindingDigitIndex } from './matching'
import type { KeybindingMatchOptions, KeybindingOverrides } from './types'
import type { WindowShortcutAction, WindowShortcutInput } from './window-shortcut-policy'

export function resolveIndexShortcut(
  input: WindowShortcutInput,
  platform: NodeJS.Platform,
  overrides: KeybindingOverrides | undefined,
  options: KeybindingMatchOptions
): WindowShortcutAction | null {
  const bot = matchKeybindingDigitIndex('bot.selectByIndex', input, platform, overrides, options)
  if (bot !== null) {
    return { type: 'jumpToBotIndex', index: bot }
  }
  const workspace = matchKeybindingDigitIndex(
    'workspace.selectByIndex',
    input,
    platform,
    overrides,
    options
  )
  if (workspace !== null) {
    return { type: 'jumpToWorktreeIndex', index: workspace }
  }
  const tab = matchKeybindingDigitIndex('tab.selectByIndex', input, platform, overrides, options)
  return tab === null ? null : { type: 'jumpToTabIndex', index: tab }
}

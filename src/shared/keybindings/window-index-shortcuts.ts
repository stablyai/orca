import { matchKeybindingDigitIndex } from './matching'
import type { KeybindingMatchOptions, KeybindingOverrides } from './types'
import type { WindowShortcutAction, WindowShortcutInput } from './window-shortcut-policy'

export function resolveIndexShortcut(
  input: WindowShortcutInput,
  platform: NodeJS.Platform,
  overrides: KeybindingOverrides | undefined,
  options: KeybindingMatchOptions
): WindowShortcutAction | null {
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
  if (tab !== null) {
    return { type: 'jumpToTabIndex', index: tab }
  }
  const bot = matchKeybindingDigitIndex('bot.selectByIndex', input, platform, overrides, options)
  return bot === null ? null : { type: 'jumpToBotIndex', index: bot }
}

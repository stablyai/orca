import type { WindowShortcutInput } from '../../keybindings/window-shortcut-policy'
import type { KeybindingActionId } from '../../keybindings/types'
import type { KeybindingSequencePendingSnapshot } from '../../keybindings/sequence-matcher'

export type GuestShortcutSequenceUpdate =
  | { type: 'pending'; token: number; snapshot: KeybindingSequencePendingSnapshot }
  | { type: 'clear'; token: number }
  | { type: 'run'; actionId: KeybindingActionId; floatingWorkspaceFocused: boolean }

/** The page a guest-forwarded chrome chord (reload, history, address bar) is aimed at. */
export type BrowserPageCommandTarget = {
  browserPageId: string
}

export type BrowserHistoryNavigateCommand = BrowserPageCommandTarget & {
  direction: 'back' | 'forward'
}

/** The plugin command main claimed a chord for. */
export type ClaimedPluginCommand = {
  pluginKey: string
  id: string
  context: 'global' | 'workspace'
  handler: { type: 'built-in'; action: string } | { type: 'worker' }
}

/** A tab chord a focused page hands back to Orca; the renderer replays it as a key event. */
export type BrowserPageTabShortcut = Pick<
  WindowShortcutInput,
  'key' | 'code' | 'alt' | 'meta' | 'control' | 'shift' | 'doubleTapModifier'
> & { pluginCommand?: ClaimedPluginCommand }

export function replayableShortcut(input: BrowserPageTabShortcut): BrowserPageTabShortcut {
  const { key, code, alt, meta, control, shift, doubleTapModifier } = input
  return { key, code, alt, meta, control, shift, doubleTapModifier }
}

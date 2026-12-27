import type { WindowShortcutInput } from '../../keybindings/window-shortcut-policy'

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
> & {
  pluginCommand?: ClaimedPluginCommand
  /** A workspace action may only run if its source page still belongs to the current selection. */
  workspaceSource?: BrowserPageCommandTarget & { worktreeId: string; generation: string }
}

export function replayableShortcut(input: BrowserPageTabShortcut): BrowserPageTabShortcut {
  const { key, code, alt, meta, control, shift, doubleTapModifier } = input
  return { key, code, alt, meta, control, shift, doubleTapModifier }
}

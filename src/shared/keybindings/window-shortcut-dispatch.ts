import { dictationShortcutMode } from '../speech/dictation/dictation-shortcut-mode'
import type { VoiceSettings } from '../speech/speech-types'
import { textInputOwnsComposition, type TextShortcutInput } from './text-input-shortcut-policy'
import type { WindowShortcutAction } from './window-shortcut-policy'

/** A hold needs its keyup, so dispatch the press without preventing the keydown. */
export type WindowShortcutDispatch = 'pass' | 'consume' | 'dispatch' | 'hold'

export type WindowShortcutDispatchContext = {
  input: TextShortcutInput
  isAutoRepeat: boolean
  tracksModifierRelease?: boolean
  floatingTerminalInputFocused: boolean
  floatingPanelFocused: boolean
  voice: Pick<VoiceSettings, 'enabled' | 'dictationMode' | 'dictationHoldToRecord'> | undefined
}

/** Shared by every window router so a resolved chord behaves the same wherever it was caught. */
export function resolveWindowShortcutDispatch(
  action: WindowShortcutAction,
  context: WindowShortcutDispatchContext
): WindowShortcutDispatch {
  const { input, isAutoRepeat } = context
  if (
    context.floatingTerminalInputFocused &&
    (action.type === 'toggleLeftSidebar' || action.type === 'toggleRightSidebar')
  ) {
    return 'pass'
  }

  const isIndexJump = action.type === 'jumpToWorktreeIndex' || action.type === 'jumpToTabIndex'
  // Renderer index handlers skip repeats; contain them here or raw keys leak to xterm/DOM.
  if (isIndexJump && isAutoRepeat) {
    return 'consume'
  }
  // Floating-panel ownership routes index jumps to its renderer tabs instead of the main workspace.
  if (isIndexJump && context.floatingPanelFocused) {
    return 'pass'
  }

  // Hold and Auto need renderer keyup; consume only single-keydown toggles.
  if (action.type === 'dictationKeyDown') {
    // No model still dispatches: the renderer's startDictation shows the setup toast.
    if (!context.voice?.enabled || textInputOwnsComposition(input)) {
      return 'pass'
    }
    const dictationMode = dictationShortcutMode(context.voice)
    if (input.doubleTapModifier && context.tracksModifierRelease && dictationMode !== 'toggle') {
      return isAutoRepeat ? 'pass' : 'hold'
    }
    // In isolated frames only a toggle can finish without a keyup.
    const toggles =
      dictationMode === 'toggle' ||
      (dictationMode === 'auto' && input.doubleTapModifier !== undefined)
    if (!toggles) {
      return 'pass'
    }
    return isAutoRepeat ? 'consume' : 'dispatch'
  }

  if (
    (action.type === 'toggleQuickCommandsMenu' || action.type === 'toggleQuickOpen') &&
    isAutoRepeat
  ) {
    return 'consume'
  }
  return 'dispatch'
}

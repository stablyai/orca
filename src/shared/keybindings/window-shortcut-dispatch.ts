import { dictationShortcutMode } from '../speech/dictation/dictation-shortcut-mode'
import type { VoiceSettings } from '../speech/speech-types'
import { textInputOwnsComposition, type TextShortcutInput } from './text-input-shortcut-policy'
import type { WindowShortcutAction } from './window-shortcut-policy'

/** pass: leave the key to the page; consume: swallow it without acting; dispatch: run the action. */
export type WindowShortcutDispatch = 'pass' | 'consume' | 'dispatch'

export type WindowShortcutDispatchContext = {
  input: TextShortcutInput
  isAutoRepeat: boolean
  floatingTerminalInputFocused: boolean
  floatingPanelFocused: boolean
  voice:
    | Pick<VoiceSettings, 'enabled' | 'dictationMode' | 'dictationHoldToRecord' | 'control'>
    | undefined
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
    // A double tap has no release to hold, so Auto toggles on it.
    const toggles =
      dictationMode === 'toggle' ||
      (dictationMode === 'auto' && input.doubleTapModifier !== undefined)
    if (!toggles) {
      return 'pass'
    }
    return isAutoRepeat ? 'consume' : 'dispatch'
  }

  // Why: the control toggle is renderer-owned (the control bus decides start vs stop);
  // main only gates on the feature flag and swallows auto-repeat so a held chord fires once.
  if (action.type === 'voiceControlToggle') {
    if (context.voice?.control?.enabled !== true) {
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

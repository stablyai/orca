import { dictationShortcutMode } from '../speech/dictation/dictation-shortcut-mode'
import type { VoiceSettings } from '../speech/speech-types'
import { textInputOwnsComposition, type TextShortcutInput } from './text-input-shortcut-policy'
import type { WindowShortcutAction } from './window-shortcut-policy'

/** pass: leave key to page; consume: swallow; dispatch: swallow and run; dispatch-pass: run without preventing keydown. */
export type WindowShortcutDispatch = 'pass' | 'consume' | 'dispatch' | 'dispatch-pass'

export type WindowShortcutDispatchContext = {
  input: TextShortcutInput
  isAutoRepeat: boolean
  floatingTerminalInputFocused: boolean
  floatingPanelFocused: boolean
  /** True when focus is inside a sandboxed iframe whose keyup cannot reach the outer renderer. */
  sandboxedFrameFocused?: boolean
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
    if (textInputOwnsComposition(input)) {
      return 'pass'
    }
    const dictationMode = dictationShortcutMode(context.voice)
    if (!context.voice?.enabled) {
      return isAutoRepeat ? 'consume' : 'dispatch'
    }
    if (dictationMode === 'toggle') {
      return isAutoRepeat ? 'consume' : 'dispatch'
    }
    const doubleTapModifier = action.doubleTapModifier ?? input.doubleTapModifier
    if (doubleTapModifier !== undefined) {
      // Sandboxed iframes isolate keyup from the outer renderer: Auto falls back to toggle and Hold passes.
      if (context.sandboxedFrameFocused) {
        return dictationMode === 'auto' ? (isAutoRepeat ? 'consume' : 'dispatch') : 'pass'
      }
      // Signal hold-start from the authoritative detector without preventing keydown so modifier keyup still arrives.
      return isAutoRepeat ? 'pass' : 'dispatch-pass'
    }
    return 'pass'
  }

  if (
    (action.type === 'toggleQuickCommandsMenu' ||
      action.type === 'toggleQuickOpen' ||
      action.type === 'openNewWorkspace') &&
    isAutoRepeat
  ) {
    return 'consume'
  }
  return 'dispatch'
}

import { keyTokenFromInput } from './input-key-identities'
import { keybindingMatchesAction } from './matching'
import { hasModifier } from './parser'
import { textInputOwnsComposition, type TextShortcutInput } from './text-input-shortcut-policy'
import type { KeybindingActionId, KeybindingMatchOptions, KeybindingOverrides } from './types'
import {
  getWindowShortcutActionId,
  windowShortcutActionCapturesTerminal,
  type WindowShortcutAction,
  type WindowShortcutInput
} from './window-shortcut-policy'
import { dictationShortcutMode } from '../speech/dictation/dictation-shortcut-mode'
import type { VoiceSettings } from '../speech/speech-types'

/** pass: leave the key to the page; consume: swallow it without acting; dispatch: run the action. */
export type WindowShortcutDispatch = 'pass' | 'consume' | 'dispatch'

export type WindowShortcutVoiceSettings = {
  enabled: boolean
  dictationMode?: string
  dictationHoldToRecord?: boolean
}

export type WindowShortcutDispatchContext = {
  input: TextShortcutInput
  isAutoRepeat: boolean
  floatingTerminalInputFocused: boolean
  floatingPanelFocused: boolean
  voice:
    | Pick<VoiceSettings, 'enabled' | 'dictationMode' | 'dictationHoldToRecord'>
    | WindowShortcutVoiceSettings
    | undefined
}

export type WindowShortcutDispatchFocus = {
  floatingTerminalInputFocused: boolean
  floatingPanelFocused: boolean
}

export type WindowShortcutDispatchDecision =
  | { kind: 'pass' }
  | { kind: 'consume-only' }
  | {
      kind: 'dispatch'
      action: WindowShortcutAction
      capturedTerminalActionId: KeybindingActionId | null
      preferBrowserAddressBar: boolean
    }

// TipTap owns bare Cmd/Ctrl+B and Cmd/Ctrl+K; preserve modifier variants.
export function isMarkdownEditorReservedChord(
  input: WindowShortcutInput,
  platform: NodeJS.Platform
): boolean {
  const primary = platform === 'darwin' ? hasModifier(input, 'meta') : hasModifier(input, 'control')
  const secondary =
    platform === 'darwin' ? hasModifier(input, 'control') : hasModifier(input, 'meta')
  const token = keyTokenFromInput(input, platform)
  return (
    primary &&
    !secondary &&
    !hasModifier(input, 'alt') &&
    !hasModifier(input, 'shift') &&
    (input.code === 'KeyB' || token === 'B' || token === 'K')
  )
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

  if (
    (action.type === 'toggleQuickCommandsMenu' || action.type === 'toggleQuickOpen') &&
    isAutoRepeat
  ) {
    return 'consume'
  }
  return 'dispatch'
}

/** Pure routing decision shared by Electron main-window and Orca Web global shortcut dispatch. */
export function decideResolvedWindowShortcutDispatch(args: {
  action: WindowShortcutAction
  focus: WindowShortcutDispatchFocus
  voiceSettings: WindowShortcutVoiceSettings | undefined
  isAutoRepeat: boolean
  focusedShortcutContext: KeybindingMatchOptions
  input: TextShortcutInput
  platform: NodeJS.Platform
  keybindings?: KeybindingOverrides
}): WindowShortcutDispatchDecision {
  const {
    action,
    focus,
    voiceSettings,
    isAutoRepeat,
    focusedShortcutContext,
    input,
    platform,
    keybindings
  } = args

  const dispatch = resolveWindowShortcutDispatch(action, {
    input,
    isAutoRepeat,
    floatingTerminalInputFocused: focus.floatingTerminalInputFocused,
    floatingPanelFocused: focus.floatingPanelFocused,
    voice: voiceSettings
  })
  if (dispatch === 'pass') {
    return { kind: 'pass' }
  }
  if (dispatch === 'consume') {
    return { kind: 'consume-only' }
  }

  const capturedTerminalActionId =
    focusedShortcutContext.context === 'terminal' &&
    focusedShortcutContext.terminalShortcutPolicy === 'orca-first' &&
    windowShortcutActionCapturesTerminal(action)
      ? getWindowShortcutActionId(action)
      : null

  const preferBrowserAddressBar =
    action.type === 'toggleRightSidebar' &&
    focusedShortcutContext.context !== 'terminal' &&
    keybindingMatchesAction('browser.focusAddressBar', input, platform, keybindings)

  return {
    kind: 'dispatch',
    action,
    capturedTerminalActionId,
    preferBrowserAddressBar
  }
}

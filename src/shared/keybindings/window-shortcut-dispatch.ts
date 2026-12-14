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

export type WindowShortcutDispatchFocus = {
  floatingTerminalInputFocused: boolean
  floatingPanelFocused: boolean
}

export type WindowShortcutVoiceSettings = {
  enabled: boolean
  dictationMode?: string
  dictationHoldToRecord?: boolean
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
  return (
    primary &&
    !secondary &&
    !hasModifier(input, 'alt') &&
    !hasModifier(input, 'shift') &&
    (input.code === 'KeyB' || keyTokenFromInput(input, platform) === 'K')
  )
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

  if (
    focus.floatingTerminalInputFocused &&
    (action.type === 'toggleLeftSidebar' || action.type === 'toggleRightSidebar')
  ) {
    return { kind: 'pass' }
  }

  const isIndexJump = action.type === 'jumpToWorktreeIndex' || action.type === 'jumpToTabIndex'
  if (isIndexJump && isAutoRepeat) {
    // Renderer index handlers skip repeats; contain them here or raw keys leak to xterm/DOM.
    return { kind: 'consume-only' }
  }

  // Floating-panel ownership routes index jumps to its renderer tabs instead of the main workspace.
  if (focus.floatingPanelFocused && isIndexJump) {
    return { kind: 'pass' }
  }

  const capturedTerminalActionId =
    focusedShortcutContext.context === 'terminal' &&
    focusedShortcutContext.terminalShortcutPolicy === 'orca-first' &&
    windowShortcutActionCapturesTerminal(action)
      ? getWindowShortcutActionId(action)
      : null

  // Hold and Auto need renderer keyup; consume only single-keydown toggles here.
  if (action.type === 'dictationKeyDown') {
    // No model still forwards: the renderer's startDictation shows the setup toast.
    if (!voiceSettings?.enabled || textInputOwnsComposition(input)) {
      return { kind: 'pass' }
    }
    const dictationMode = dictationShortcutMode(voiceSettings)
    // A double tap has no release to hold, so Auto toggles on it.
    const toggles =
      dictationMode === 'toggle' ||
      (dictationMode === 'auto' && input.doubleTapModifier !== undefined)
    if (!toggles) {
      return { kind: 'pass' }
    }
    if (isAutoRepeat) {
      return { kind: 'consume-only' }
    }
    return {
      kind: 'dispatch',
      action,
      capturedTerminalActionId,
      preferBrowserAddressBar: false
    }
  }

  if (
    (action.type === 'toggleQuickCommandsMenu' || action.type === 'toggleQuickOpen') &&
    isAutoRepeat
  ) {
    return { kind: 'consume-only' }
  }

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

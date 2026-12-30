import { dictationShortcutMode } from '../speech/dictation/dictation-shortcut-mode'
import type { VoiceSettings } from '../speech/speech-types'
import { textInputOwnsComposition, type TextShortcutInput } from './text-input-shortcut-policy'
import type { WindowShortcutAction } from './window-shortcut-policy'
import { keybindingMatchesAction } from './matching'
import type { KeybindingOverrides } from './types'

export type RightSidebarShortcutOptions = {
  preferBrowserAddressBar?: boolean
  preferChatSelection?: boolean
}

/** Main consumes the sidebar chord before the page can check which surface owns it. */
export function rightSidebarShortcutOptions(
  input: TextShortcutInput,
  platform: NodeJS.Platform,
  keybindings?: KeybindingOverrides
): RightSidebarShortcutOptions {
  return {
    preferBrowserAddressBar: keybindingMatchesAction(
      'browser.focusAddressBar',
      input,
      platform,
      keybindings
    ),
    preferChatSelection:
      !textInputOwnsComposition(input) &&
      keybindingMatchesAction('chat.addSelectionToChat', input, platform, keybindings)
  }
}

/** pass: leave the key to the page; consume: swallow it without acting; dispatch: run the action. */
export type WindowShortcutDispatch = 'pass' | 'consume' | 'dispatch'

export type WindowShortcutDispatchContext = {
  input: TextShortcutInput
  isAutoRepeat: boolean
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
    // Off leaves the chord to the page: Ctrl+E is end-of-line in a terminal.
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
    (action.type === 'toggleQuickCommandsMenu' ||
      action.type === 'toggleRightSidebar' ||
      action.type === 'toggleQuickOpen' ||
      action.type === 'openNewWorkspace') &&
    isAutoRepeat
  ) {
    return 'consume'
  }
  return 'dispatch'
}

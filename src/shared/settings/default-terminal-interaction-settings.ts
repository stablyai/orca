import type { GlobalSettings } from './global-settings-types'

/** Defaults of the Terminal > Interaction settings. */
export const DEFAULT_TERMINAL_INTERACTION_SETTINGS = {
  // Why: opt-in only, matching Ghostty's default (upgrades never enable it unexpectedly).
  terminalFocusFollowsMouse: false,
  // Why: xterm's default; turning it off keeps a scrolled-up reading position while typing.
  terminalScrollOnUserInput: true,
  terminalAgentExitResumePrompt: true,
  terminalClipboardOnSelect: false,
  // Trim only the shared leading-space gutter, preserving relative indentation.
  terminalCopyTrimsGutter: true,
  // Default OSC52 supports Zellij/tmux/nvim with queries disabled and capped writes; the stamp migrates persisted false once in both Electron and web localStorage stores.
  terminalAllowOsc52Clipboard: true,
  terminalAllowOsc52ClipboardDefaultedOnForAllUsers: true
} satisfies Partial<GlobalSettings>

export const NATIVE_CHAT_SEND_SHORTCUT_OPTIONS = ['enter', 'mod-enter', 'alt-enter'] as const

export type NativeChatSendShortcut = (typeof NATIVE_CHAT_SEND_SHORTCUT_OPTIONS)[number]

export const DEFAULT_NATIVE_CHAT_SEND_SHORTCUT: NativeChatSendShortcut = 'enter'

type SendShortcutEvent = {
  key: string
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
}

/** The same key in the app's own keybinding notation, so every surface labels it identically. */
export function nativeChatSendShortcutBinding(
  shortcut: NativeChatSendShortcut
): 'Alt+Enter' | 'Enter' | 'Mod+Enter' {
  switch (shortcut) {
    case 'enter':
      return 'Enter'
    case 'mod-enter':
      return 'Mod+Enter'
    case 'alt-enter':
      return 'Alt+Enter'
  }
}

/** Which modifier the configured send chord carries; None means a bare Enter. */
export function nativeChatSendShortcutModifier(
  shortcut: NativeChatSendShortcut
): 'Alt' | 'Mod' | 'None' {
  switch (shortcut) {
    case 'enter':
      return 'None'
    case 'mod-enter':
      return 'Mod'
    case 'alt-enter':
      return 'Alt'
  }
}

export function isNativeChatSendShortcut(value: unknown): value is NativeChatSendShortcut {
  return NATIVE_CHAT_SEND_SHORTCUT_OPTIONS.some((option): boolean => option === value)
}

function hasModifier(
  event: SendShortcutEvent,
  modifier: 'Alt' | 'Mod' | 'None',
  platform: NodeJS.Platform
): boolean {
  // Mod is Cmd on macOS and Ctrl elsewhere, and the other one must stay up: the same rule the
  // keybinding matcher applies, so a chord never sends on a key no label shows.
  const modKey = platform === 'darwin' ? event.metaKey : event.ctrlKey
  const otherKey = platform === 'darwin' ? event.ctrlKey : event.metaKey
  switch (modifier) {
    case 'None':
      return !event.metaKey && !event.ctrlKey && !event.altKey
    case 'Alt':
      return event.altKey && !event.metaKey && !event.ctrlKey
    case 'Mod':
      return modKey && !otherKey && !event.altKey
  }
}

export function matchesNativeChatSendShortcut(
  event: SendShortcutEvent,
  shortcut: NativeChatSendShortcut,
  platform: NodeJS.Platform
): boolean {
  return (
    event.key === 'Enter' &&
    !event.shiftKey &&
    hasModifier(event, nativeChatSendShortcutModifier(shortcut), platform)
  )
}

/** The key that breaks the line: Shift+Enter while Enter sends, plain Enter once a chord does. */
export function nativeChatLineBreakBinding(
  shortcut: NativeChatSendShortcut
): 'Enter' | 'Shift+Enter' {
  return shortcut === 'enter' ? 'Shift+Enter' : 'Enter'
}

/** A chord send leaves bare Enter to the editor, which turns it into a newline. */
export function nativeChatPlainEnterInsertsNewline(shortcut: NativeChatSendShortcut): boolean {
  return shortcut !== 'enter'
}

/** Cmd/Ctrl+Enter is the alternate-send chord; a user who made it the send key has no alternate. */
export function nativeChatAlternateChordAvailable(shortcut: NativeChatSendShortcut): boolean {
  return shortcut !== 'mod-enter'
}

/** Which key sends a chat message; with any but `enter`, plain Enter adds a line. */
export type NativeChatSendShortcut = 'enter' | 'mod-enter' | 'shift-enter'

export function nativeChatSendShortcut(
  settings: { readonly nativeChatSendShortcut?: unknown } | null | undefined
): NativeChatSendShortcut {
  const shortcut = settings?.nativeChatSendShortcut
  return shortcut === 'mod-enter' || shortcut === 'shift-enter' ? shortcut : 'enter'
}

/** `alternate` sends the other way than the follow-up setting; its chord moves aside when Mod+Enter sends. */
export const NATIVE_CHAT_SEND_BINDINGS = {
  enter: { send: 'Enter', alternate: 'Mod+Enter' },
  'mod-enter': { send: 'Mod+Enter', alternate: 'Mod+Alt+Enter' },
  'shift-enter': { send: 'Shift+Enter', alternate: 'Mod+Enter' }
} as const satisfies Record<NativeChatSendShortcut, { send: string; alternate: string }>

export type NativeChatEnterAction = 'send' | 'alternate' | 'steer-head' | 'newline'

/** What an Enter press means, or null for any other key. Callers rule out IME composition first. */
export function nativeChatEnterAction(
  event: { key: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean },
  shortcut: NativeChatSendShortcut,
  isMac: boolean
): NativeChatEnterAction | null {
  if (event.key !== 'Enter') {
    return null
  }
  const mod = isMac ? event.metaKey : event.ctrlKey
  if (event.shiftKey) {
    if (mod) {
      return 'steer-head'
    }
    return shortcut === 'shift-enter' && !event.altKey ? 'send' : 'newline'
  }
  if (event.altKey && !event.ctrlKey && !event.metaKey) {
    return 'newline'
  }
  if (shortcut === 'enter') {
    return mod ? 'alternate' : 'send'
  }
  if (!mod) {
    return 'newline'
  }
  return shortcut === 'shift-enter' || event.altKey ? 'alternate' : 'send'
}

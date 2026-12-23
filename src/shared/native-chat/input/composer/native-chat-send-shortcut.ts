/** Which key sends a chat message; with `mod-enter`, plain Enter adds a line. */
export type NativeChatSendShortcut = 'enter' | 'mod-enter'

export function nativeChatSendShortcut(
  settings: { readonly nativeChatSendShortcut?: unknown } | null | undefined
): NativeChatSendShortcut {
  return settings?.nativeChatSendShortcut === 'mod-enter' ? 'mod-enter' : 'enter'
}

/** `alternate` sends the other way than the follow-up setting; its chord moves aside when Mod+Enter sends. */
export const NATIVE_CHAT_SEND_BINDINGS = {
  enter: { send: 'Enter', alternate: 'Mod+Enter' },
  'mod-enter': { send: 'Mod+Enter', alternate: 'Mod+Alt+Enter' }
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
    return mod ? 'steer-head' : 'newline'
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
  return event.altKey ? 'alternate' : 'send'
}

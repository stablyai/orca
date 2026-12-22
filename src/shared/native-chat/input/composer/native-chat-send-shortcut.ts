export const NATIVE_CHAT_SEND_SHORTCUTS = ['enter', 'mod-enter'] as const

export type NativeChatSendShortcut = (typeof NATIVE_CHAT_SEND_SHORTCUTS)[number]

export const DEFAULT_NATIVE_CHAT_SEND_SHORTCUT: NativeChatSendShortcut = 'enter'

export type NativeChatShortcutKeyEvent = {
  key: string
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  keyCode?: number
  isComposing?: boolean
  nativeEvent?: {
    keyCode?: number
    isComposing?: boolean
  }
}

export function normalizeNativeChatSendShortcut(value: unknown): NativeChatSendShortcut {
  return value === 'mod-enter' ? 'mod-enter' : DEFAULT_NATIVE_CHAT_SEND_SHORTCUT
}

export function nativeChatSendShortcut(
  settings: { readonly nativeChatSendShortcut?: unknown } | null | undefined
): NativeChatSendShortcut {
  return normalizeNativeChatSendShortcut(settings?.nativeChatSendShortcut)
}

export function isNativeChatImeKeyEvent(event: NativeChatShortcutKeyEvent): boolean {
  return (
    event.isComposing === true ||
    event.keyCode === 229 ||
    event.nativeEvent?.isComposing === true ||
    event.nativeEvent?.keyCode === 229
  )
}

export function isNativeChatPrimaryModifier(
  event: Pick<NativeChatShortcutKeyEvent, 'metaKey' | 'ctrlKey'>,
  isMac: boolean
): boolean {
  return isMac ? Boolean(event.metaKey) && !event.ctrlKey : Boolean(event.ctrlKey) && !event.metaKey
}

export function matchesNativeChatSendShortcut(
  event: NativeChatShortcutKeyEvent,
  shortcut: NativeChatSendShortcut,
  isMac: boolean
): boolean {
  if (isNativeChatImeKeyEvent(event) || event.key !== 'Enter' || event.altKey || event.shiftKey) {
    return false
  }
  if (shortcut === 'mod-enter') {
    return isNativeChatPrimaryModifier(event, isMac)
  }
  return !event.metaKey && !event.ctrlKey
}

export function matchesNativeChatAlternateShortcut(
  event: NativeChatShortcutKeyEvent,
  shortcut: NativeChatSendShortcut,
  isMac: boolean
): boolean {
  if (isNativeChatImeKeyEvent(event) || event.key !== 'Enter' || event.altKey) {
    return false
  }
  if (!isNativeChatPrimaryModifier(event, isMac)) {
    return false
  }
  return shortcut === 'mod-enter' ? Boolean(event.shiftKey) : !event.shiftKey
}

export function formatNativeChatSendShortcutKeys(
  shortcut: NativeChatSendShortcut,
  platform: NodeJS.Platform
): string[] {
  if (shortcut === 'mod-enter') {
    return platform === 'darwin' ? ['⌘', 'Enter'] : ['Ctrl', 'Enter']
  }
  return ['Enter']
}

export function formatNativeChatAlternateShortcutKeys(
  shortcut: NativeChatSendShortcut,
  platform: NodeJS.Platform
): string[] {
  if (shortcut === 'mod-enter') {
    return platform === 'darwin' ? ['⌘', '⇧', 'Enter'] : ['Ctrl', 'Shift', 'Enter']
  }
  return platform === 'darwin' ? ['⌘', 'Enter'] : ['Ctrl', 'Enter']
}

export function getNativeChatSendShortcutLabel(
  shortcut: NativeChatSendShortcut,
  platform: NodeJS.Platform
): string {
  if (shortcut === 'mod-enter') {
    return platform === 'darwin' ? '⌘ Enter' : 'Ctrl+Enter'
  }
  return 'Enter'
}

export function getNativeChatAlternateShortcutLabel(
  shortcut: NativeChatSendShortcut,
  platform: NodeJS.Platform
): string {
  if (shortcut === 'mod-enter') {
    return platform === 'darwin' ? '⌘⇧Enter' : 'Ctrl+Shift+Enter'
  }
  return platform === 'darwin' ? '⌘ Enter' : 'Ctrl+Enter'
}

export function getNativeChatSendAriaKeyShortcuts(
  shortcut: NativeChatSendShortcut,
  platform: NodeJS.Platform
): string {
  if (shortcut === 'mod-enter') {
    return platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter'
  }
  return 'Enter'
}

export function getNativeChatAlternateAriaKeyShortcuts(
  shortcut: NativeChatSendShortcut,
  platform: NodeJS.Platform
): string {
  if (shortcut === 'mod-enter') {
    return platform === 'darwin' ? 'Meta+Shift+Enter' : 'Control+Shift+Enter'
  }
  return platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter'
}

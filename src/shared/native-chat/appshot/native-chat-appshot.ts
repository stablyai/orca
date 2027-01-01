/** Main pushes a finished Appshot to the renderer that owns the chat message boxes. */
export const NATIVE_CHAT_APPSHOT_CHANNEL = 'nativeChat:appshot'

/** A renderer reports that one of its chat message boxes was used, so main knows the last used chat's window. */
export const NATIVE_CHAT_COMPOSER_USED_CHANNEL = 'nativeChat:composerUsed'

export const NATIVE_CHAT_APPSHOT_DEFAULT_SHORTCUT = 'Control+Alt+Command+A'

export type NativeChatAppshotSettings = {
  /** macOS: a global shortcut picks the front window and attaches it to the last used chat. Absent = off. */
  nativeChatAppshotEnabled?: boolean
  /** Electron accelerator; invalid or absent values use the default chord. */
  nativeChatAppshotShortcut?: string
}

export type NativeChatAppshotUnavailableReason = 'platform' | 'helper' | 'permissions' | 'team'

export type NativeChatAppshotPayload =
  | { kind: 'image'; png: Uint8Array; width: number; height: number }
  | { kind: 'unavailable'; reason: NativeChatAppshotUnavailableReason }

const MODIFIERS = new Set([
  'command',
  'cmd',
  'control',
  'ctrl',
  'commandorcontrol',
  'cmdorctrl',
  'alt',
  'option',
  'shift',
  'super',
  'meta'
])

/** Electron's named accelerator keys, besides single characters, F1-F24 and the number pad. */
const NAMED_KEYS = new Set([
  'plus',
  'space',
  'tab',
  'capslock',
  'numlock',
  'scrolllock',
  'backspace',
  'delete',
  'insert',
  'return',
  'enter',
  'up',
  'down',
  'left',
  'right',
  'home',
  'end',
  'pageup',
  'pagedown',
  'escape',
  'esc',
  'printscreen',
  'volumeup',
  'volumedown',
  'volumemute',
  'medianexttrack',
  'mediaprevioustrack',
  'mediastop',
  'mediaplaypause'
])
const CHARACTER_OR_NUMBERED_KEY =
  /^(?:[!-~]|f(?:[1-9]|1\d|2[0-4])|num(?:\d|dec|add|sub|mult|div))$/i

/** Window capture in the helper needs macOS 14. */
export function nativeChatAppshotSupported(platform: string, systemVersion: string): boolean {
  return platform === 'darwin' && Number(systemVersion.split('.')[0]) >= 14
}

/** A user-entered Electron accelerator, or the default when Electron can't register it: it needs one
 *  known key and a modifier. A key alone or with only Shift would take over typing in every app. */
export function normalizeNativeChatAppshotShortcut(value: unknown): string {
  if (typeof value !== 'string') {
    return NATIVE_CHAT_APPSHOT_DEFAULT_SHORTCUT
  }
  const parts = value
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
  const keys = parts.filter((part) => !MODIFIERS.has(part.toLowerCase()))
  const modifiers = parts.filter((part) => MODIFIERS.has(part.toLowerCase()))
  if (
    keys.length !== 1 ||
    !(CHARACTER_OR_NUMBERED_KEY.test(keys[0]) || NAMED_KEYS.has(keys[0].toLowerCase())) ||
    modifiers.every((part) => part.toLowerCase() === 'shift') ||
    parts.length > 5
  ) {
    return NATIVE_CHAT_APPSHOT_DEFAULT_SHORTCUT
  }
  return parts.join('+')
}

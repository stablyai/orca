import { describe, expect, it } from 'vitest'
import {
  NATIVE_CHAT_APPSHOT_DEFAULT_SHORTCUT,
  nativeChatAppshotSupported,
  normalizeNativeChatAppshotShortcut
} from './native-chat-appshot'

describe('normalizeNativeChatAppshotShortcut', () => {
  it('keeps a modifier chord', () => {
    expect(normalizeNativeChatAppshotShortcut(' Command + Shift + 2 ')).toBe('Command+Shift+2')
  })

  it.each(['Command+F12', 'Alt+Space', 'Control+num5', 'Command+Plus', 'Command+,'])(
    'keeps the Electron key in %s',
    (value) => {
      expect(normalizeNativeChatAppshotShortcut(value)).toBe(value)
    }
  )

  it.each(['Command+NotAKey', 'Command+F25', 'Command+ä', 'Shift+A'])(
    'falls back for %s, which would not work or would take over typing',
    (value) => {
      expect(normalizeNativeChatAppshotShortcut(value)).toBe(NATIVE_CHAT_APPSHOT_DEFAULT_SHORTCUT)
    }
  )

  it('falls back for bare keys, modifier-only and malformed input', () => {
    for (const value of ['A', 'Command+Shift', 'Command+A+B', '', 42, undefined]) {
      expect(normalizeNativeChatAppshotShortcut(value)).toBe(NATIVE_CHAT_APPSHOT_DEFAULT_SHORTCUT)
    }
  })
})

describe('nativeChatAppshotSupported', () => {
  it('needs macOS 14 or later', () => {
    expect(nativeChatAppshotSupported('darwin', '14.0')).toBe(true)
    expect(nativeChatAppshotSupported('darwin', '27.2.1')).toBe(true)
    expect(nativeChatAppshotSupported('darwin', '13.7.8')).toBe(false)
    expect(nativeChatAppshotSupported('darwin', '')).toBe(false)
    expect(nativeChatAppshotSupported('win32', '26.0')).toBe(false)
  })
})

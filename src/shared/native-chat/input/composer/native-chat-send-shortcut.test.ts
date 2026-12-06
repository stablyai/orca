import { describe, expect, it } from 'vitest'
import {
  DEFAULT_NATIVE_CHAT_SEND_SHORTCUT,
  matchesNativeChatSendShortcut,
  nativeChatAlternateChordAvailable,
  nativeChatPlainEnterInsertsNewline,
  nativeChatSendShortcutSearchTerms
} from './native-chat-send-shortcut'

const key = (
  modifiers: Partial<Record<'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey', boolean>> = {}
) => ({
  key: 'Enter',
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...modifiers
})

describe('chat send shortcut', () => {
  it('sends on a bare Enter by default, and never on a chord', () => {
    expect(matchesNativeChatSendShortcut(key(), DEFAULT_NATIVE_CHAT_SEND_SHORTCUT, 'win32')).toBe(
      true
    )
    expect(matchesNativeChatSendShortcut(key({ shiftKey: true }), 'enter', 'win32')).toBe(false)
    expect(matchesNativeChatSendShortcut(key({ ctrlKey: true }), 'enter', 'win32')).toBe(false)
    expect(matchesNativeChatSendShortcut(key({ metaKey: true }), 'enter', 'win32')).toBe(false)
    expect(nativeChatPlainEnterInsertsNewline('enter')).toBe(false)
    expect(nativeChatAlternateChordAvailable('enter')).toBe(true)
  })

  it('sends the chord only on the modifier its own label shows', () => {
    expect(matchesNativeChatSendShortcut(key({ metaKey: true }), 'mod-enter', 'darwin')).toBe(true)
    expect(matchesNativeChatSendShortcut(key({ ctrlKey: true }), 'mod-enter', 'darwin')).toBe(false)
    expect(matchesNativeChatSendShortcut(key({ ctrlKey: true }), 'mod-enter', 'win32')).toBe(true)
    expect(matchesNativeChatSendShortcut(key({ ctrlKey: true }), 'mod-enter', 'linux')).toBe(true)
    expect(matchesNativeChatSendShortcut(key({ metaKey: true }), 'mod-enter', 'win32')).toBe(false)
    // Cmd+Ctrl together is neither chord, so the editor keeps the Enter.
    expect(
      matchesNativeChatSendShortcut(key({ metaKey: true, ctrlKey: true }), 'mod-enter', 'darwin')
    ).toBe(false)
    expect(matchesNativeChatSendShortcut(key(), 'mod-enter', 'darwin')).toBe(false)
    expect(nativeChatPlainEnterInsertsNewline('mod-enter')).toBe(true)
    expect(nativeChatAlternateChordAvailable('mod-enter')).toBe(false)
  })

  it('keeps the alternate chord free when Alt sends', () => {
    expect(matchesNativeChatSendShortcut(key({ altKey: true }), 'alt-enter', 'win32')).toBe(true)
    expect(
      matchesNativeChatSendShortcut(key({ altKey: true, shiftKey: true }), 'alt-enter', 'win32')
    ).toBe(false)
    expect(
      matchesNativeChatSendShortcut(key({ altKey: true, ctrlKey: true }), 'alt-enter', 'win32')
    ).toBe(false)
    expect(nativeChatAlternateChordAvailable('alt-enter')).toBe(true)
  })

  it('names the chord every way a search box receives it', () => {
    for (const alias of [
      'cmd+enter',
      'cmd enter',
      'command+enter',
      'ctrl+enter',
      'control enter'
    ]) {
      expect(nativeChatSendShortcutSearchTerms('mod-enter')).toContain(alias)
    }
    expect(nativeChatSendShortcutSearchTerms('mod-enter')).toContain('Mod+Enter')
    expect(nativeChatSendShortcutSearchTerms('alt-enter')).toContain('alt+enter')
    expect(nativeChatSendShortcutSearchTerms('alt-enter')).toContain('option enter')
    expect(nativeChatSendShortcutSearchTerms('alt-enter')).not.toContain('cmd+enter')
    expect(nativeChatSendShortcutSearchTerms('enter')).toEqual(['Enter', 'enter'])
  })
})

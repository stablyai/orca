import { describe, expect, it } from 'vitest'
import {
  formatNativeChatAlternateShortcutKeys,
  formatNativeChatSendShortcutKeys,
  getNativeChatAlternateAriaKeyShortcuts,
  getNativeChatAlternateShortcutLabel,
  getNativeChatSendAriaKeyShortcuts,
  getNativeChatSendShortcutLabel,
  matchesNativeChatAlternateShortcut,
  matchesNativeChatSendShortcut,
  nativeChatSendShortcut,
  normalizeNativeChatSendShortcut
} from './native-chat-send-shortcut'

describe('native-chat-send-shortcut', () => {
  it('defaults missing or invalid persisted values to enter and preserves mod-enter', () => {
    expect(normalizeNativeChatSendShortcut(undefined)).toBe('enter')
    expect(normalizeNativeChatSendShortcut('invalid')).toBe('enter')
    expect(normalizeNativeChatSendShortcut('mod-enter')).toBe('mod-enter')
    expect(nativeChatSendShortcut(null)).toBe('enter')
    expect(nativeChatSendShortcut({ nativeChatSendShortcut: 'mod-enter' })).toBe('mod-enter')
  })

  it('matches primary send and non-conflicting alternate chords per platform while blocking IME keys', () => {
    expect(matchesNativeChatSendShortcut({ key: 'Enter' }, 'enter', false)).toBe(true)
    expect(matchesNativeChatSendShortcut({ key: 'Enter', shiftKey: true }, 'enter', false)).toBe(
      false
    )
    expect(matchesNativeChatSendShortcut({ key: 'Enter', ctrlKey: true }, 'enter', false)).toBe(
      false
    )

    expect(matchesNativeChatSendShortcut({ key: 'Enter' }, 'mod-enter', false)).toBe(false)
    expect(matchesNativeChatSendShortcut({ key: 'Enter', ctrlKey: true }, 'mod-enter', false)).toBe(
      true
    )
    expect(matchesNativeChatSendShortcut({ key: 'Enter', metaKey: true }, 'mod-enter', false)).toBe(
      false
    )
    expect(matchesNativeChatSendShortcut({ key: 'Enter', metaKey: true }, 'mod-enter', true)).toBe(
      true
    )
    expect(matchesNativeChatSendShortcut({ key: 'Enter', ctrlKey: true }, 'mod-enter', true)).toBe(
      false
    )
    expect(
      matchesNativeChatSendShortcut(
        { key: 'Enter', ctrlKey: true, keyCode: 229 },
        'mod-enter',
        false
      )
    ).toBe(false)

    expect(
      matchesNativeChatAlternateShortcut({ key: 'Enter', ctrlKey: true }, 'enter', false)
    ).toBe(true)
    expect(
      matchesNativeChatAlternateShortcut({ key: 'Enter', ctrlKey: true }, 'mod-enter', false)
    ).toBe(false)
    expect(
      matchesNativeChatAlternateShortcut(
        { key: 'Enter', ctrlKey: true, shiftKey: true },
        'mod-enter',
        false
      )
    ).toBe(true)
    expect(
      matchesNativeChatAlternateShortcut(
        { key: 'Enter', metaKey: true, shiftKey: true },
        'mod-enter',
        true
      )
    ).toBe(true)
  })

  it('formats platform-accurate labels, keycaps, and aria-keyshortcuts for both modes', () => {
    expect(formatNativeChatSendShortcutKeys('enter', 'linux')).toEqual(['Enter'])
    expect(formatNativeChatSendShortcutKeys('mod-enter', 'darwin')).toEqual(['⌘', 'Enter'])
    expect(formatNativeChatSendShortcutKeys('mod-enter', 'win32')).toEqual(['Ctrl', 'Enter'])
    expect(formatNativeChatAlternateShortcutKeys('enter', 'darwin')).toEqual(['⌘', 'Enter'])
    expect(formatNativeChatAlternateShortcutKeys('enter', 'linux')).toEqual(['Ctrl', 'Enter'])
    expect(formatNativeChatAlternateShortcutKeys('mod-enter', 'darwin')).toEqual([
      '⌘',
      '⇧',
      'Enter'
    ])
    expect(formatNativeChatAlternateShortcutKeys('mod-enter', 'win32')).toEqual([
      'Ctrl',
      'Shift',
      'Enter'
    ])
    expect(formatNativeChatAlternateShortcutKeys('mod-enter', 'linux')).toEqual([
      'Ctrl',
      'Shift',
      'Enter'
    ])

    expect(getNativeChatSendShortcutLabel('mod-enter', 'darwin')).toBe('⌘ Enter')
    expect(getNativeChatSendShortcutLabel('mod-enter', 'linux')).toBe('Ctrl+Enter')
    expect(getNativeChatAlternateShortcutLabel('enter', 'darwin')).toBe('⌘ Enter')
    expect(getNativeChatAlternateShortcutLabel('mod-enter', 'darwin')).toBe('⌘⇧Enter')
    expect(getNativeChatAlternateShortcutLabel('mod-enter', 'win32')).toBe('Ctrl+Shift+Enter')

    expect(getNativeChatSendAriaKeyShortcuts('enter', 'darwin')).toBe('Enter')
    expect(getNativeChatSendAriaKeyShortcuts('mod-enter', 'darwin')).toBe('Meta+Enter')
    expect(getNativeChatSendAriaKeyShortcuts('mod-enter', 'linux')).toBe('Control+Enter')
    expect(getNativeChatAlternateAriaKeyShortcuts('mod-enter', 'darwin')).toBe('Meta+Shift+Enter')
    expect(getNativeChatAlternateAriaKeyShortcuts('mod-enter', 'linux')).toBe('Control+Shift+Enter')
  })
})

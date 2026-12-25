import { expect, it } from 'vitest'
import {
  keybindingFromInput,
  keybindingFromInputForAction,
  keyTokenFromInput,
  shouldUseNonLatinShortcutPhysicalFallback
} from './input'
import { keybindingMatchesAction, keybindingMatchesInput } from './matching'
import type { KeybindingInput } from './types'
import { resolveWindowShortcutAction } from './window-shortcut-policy'

it('records a Cmd+Ctrl chord with both modifiers named on every platform', () => {
  const input = { key: 'k', code: 'KeyK', meta: true, control: true, alt: false, shift: false }
  expect(keybindingFromInput(input, 'darwin')).toEqual({ ok: true, value: 'Cmd+Ctrl+K' })
  expect(keybindingFromInput(input, 'win32')).toEqual({ ok: true, value: 'Cmd+Ctrl+K' })
})

it('records Home and End chords like the other navigation keys', () => {
  const home = { key: 'Home', code: 'Home', control: true }
  const end = { key: 'End', code: 'End', control: true, shift: true }
  expect(keybindingFromInput(home, 'linux')).toEqual({ ok: true, value: 'Mod+Home' })
  expect(keybindingFromInput(end, 'win32')).toEqual({ ok: true, value: 'Mod+Shift+End' })
})

it('reads a non-Latin Ctrl+letter by its physical key on Windows and Linux', () => {
  const russianCtrlV = { key: 'м', code: 'KeyV', ctrlKey: true }
  expect(keyTokenFromInput(russianCtrlV, 'win32')).toBe('V')
  expect(keyTokenFromInput(russianCtrlV, 'linux')).toBe('V')
  // Dvorak: physical KeyV types k, so the logical letter wins.
  expect(keyTokenFromInput({ key: 'k', code: 'KeyV', ctrlKey: true }, 'win32')).toBe('K')
  // AltGr arrives as Ctrl+Alt and types text.
  expect(keyTokenFromInput({ ...russianCtrlV, altKey: true }, 'win32')).toBeNull()
})

it('reads a macOS non-Latin Ctrl+letter by its physical letter key only', () => {
  const russianCtrlV = { key: 'м', code: 'KeyV', ctrlKey: true }
  expect(keyTokenFromInput(russianCtrlV, 'darwin')).toBe('V')
  expect(keyTokenFromInput({ key: '่', code: 'KeyJ', ctrlKey: true }, 'darwin')).toBe('J')
  const koreanCtrlShiftM = { key: 'ㅡ', code: 'KeyM', control: true, shift: true }
  expect(keybindingFromInput(koreanCtrlShiftM, 'darwin')).toEqual({
    ok: true,
    value: 'Ctrl+Shift+M'
  })
  expect(keybindingMatchesInput('Ctrl+Shift+M', koreanCtrlShiftM, 'darwin')).toBe(true)
  expect(keybindingMatchesInput('Ctrl+Shift+N', koreanCtrlShiftM, 'darwin')).toBe(false)
  // Latin layouts keep the logical letter: Dvorak k on KeyV, ABC m, German ü stays unbound.
  expect(keyTokenFromInput({ key: 'k', code: 'KeyV', ctrlKey: true }, 'darwin')).toBe('K')
  expect(keyTokenFromInput({ key: 'm', code: 'KeyM', ctrlKey: true }, 'darwin')).toBe('M')
  expect(keyTokenFromInput({ key: 'ü', code: 'BracketLeft', ctrlKey: true }, 'darwin')).toBeNull()
  // Non-letter physical keys are not aliased: kana ぬ on Digit1, Cyrillic х on BracketLeft.
  const kanaCtrl1 = { key: 'ぬ', code: 'Digit1', ctrlKey: true }
  const cyrillicCtrlBracket = { key: 'х', code: 'BracketLeft', ctrlKey: true }
  expect(keyTokenFromInput(kanaCtrl1, 'darwin')).toBeNull()
  expect(keybindingMatchesInput('Ctrl+1', kanaCtrl1, 'darwin')).toBe(false)
  expect(keyTokenFromInput(cyrillicCtrlBracket, 'darwin')).toBeNull()
  expect(keybindingMatchesInput('Ctrl+[', cyrillicCtrlBracket, 'darwin')).toBe(false)
  // Cmd, Cmd+Ctrl, Option and IME-owned keydowns keep their existing handling.
  expect(keyTokenFromInput({ ...russianCtrlV, ctrlKey: false, metaKey: true }, 'darwin')).toBeNull()
  for (const extra of [
    { metaKey: true },
    { altKey: true },
    { isComposing: true },
    { keyCode: 229 },
    { nativeEvent: { isComposing: true } },
    { nativeEvent: { keyCode: 229 } }
  ]) {
    expect(shouldUseNonLatinShortcutPhysicalFallback({ ...russianCtrlV, ...extra }, 'darwin')).toBe(
      false
    )
  }
})

it('records and matches a non-Latin Alt+letter by its physical key', () => {
  const russianAltW = { key: 'ц', code: 'KeyW', altKey: true }
  expect(keyTokenFromInput(russianAltW, 'win32')).toBe('W')
  expect(keybindingFromInput(russianAltW, 'win32')).toEqual({ ok: true, value: 'Alt+W' })
  expect(keybindingMatchesInput('Alt+W', russianAltW, 'win32')).toBe(true)
  // AZERTY Alt+& is the physical Digit1, so the default Alt+1 tab shortcut fires.
  expect(keybindingMatchesInput('Alt+1', { key: '&', code: 'Digit1', altKey: true }, 'win32')).toBe(
    true
  )
})

it('selects tabs from AZERTY number-row keys that type punctuation', () => {
  const resolve = (key: string, code: string, keybindings?: Record<string, string[]>) =>
    resolveWindowShortcutAction({ type: 'keyDown', key, code, alt: true }, 'win32', keybindings, {
      context: 'app'
    })
  expect(resolve("'", 'Digit4')).toEqual({ type: 'jumpToTabIndex', index: 3 })
  expect(resolve('_', 'Digit8')).toEqual({ type: 'jumpToTabIndex', index: 7 })
  // Linux Alt+AltGr on a German layout: Electron input carries no AltGr flag.
  expect(resolve('[', 'Digit8')).toBeNull()
  // A chord bound to the punctuation itself keeps it.
  expect(resolve("'", 'Digit4', { 'tab.close': ['Alt+Quote'] })).toBeNull()
})

it('records and matches macOS Shift+digit chords whose key is the shifted symbol', () => {
  const shiftedTwo = { key: '@', code: 'Digit2', control: true, shift: true }
  const focusList = { key: ')', code: 'Digit0', meta: true, shift: true }
  expect(keybindingFromInput(shiftedTwo, 'darwin')).toEqual({ ok: true, value: 'Ctrl+Shift+2' })
  expect(keybindingMatchesAction('sidebar.focusWorktreeList', focusList, 'darwin')).toBe(true)
  const germanEqual = { key: '=', code: 'Digit0', meta: true, shift: true }
  expect(keybindingMatchesAction('sidebar.focusWorktreeList', germanEqual, 'darwin')).toBe(false)
  // Shift alone types the symbol; it must not become a Shift-only binding (Shift+@ is text).
  const typedAt = { key: '@', code: 'Digit2', shift: true }
  expect(keybindingFromInputForAction('terminal.switchInputSource', typedAt, 'darwin').ok).toBe(
    false
  )
})

it('leaves a letter typed with Option to the text unless the user bound that chord', () => {
  const optionZ = (key: string) => ({ key, code: 'KeyZ', altKey: true })
  const wraps = (key: string, platform: NodeJS.Platform) =>
    keybindingMatchesAction('editor.toggleWordWrap', optionZ(key), platform)
  // Polish, Polish with Caps Lock, Latvian.
  expect(['ż', 'Ż', 'ž'].map((key) => wraps(key, 'darwin'))).toEqual([false, false, false])
  // US, Swedish, Russian, German, a dead key, Korean.
  expect(['Ω', '÷', 'ђ', '¥', 'Dead', 'z'].map((key) => wraps(key, 'darwin'))).toEqual([
    true,
    true,
    true,
    true,
    true,
    true
  ])
  expect([wraps('z', 'linux'), wraps('z', 'win32'), wraps('ż', 'linux')]).toEqual([
    true,
    true,
    true
  ])
  const optionO = { key: 'ø', code: 'KeyO', altKey: true }
  const wrapsWhenSetTo = (binding: string, input: KeybindingInput) =>
    keybindingMatchesAction('editor.toggleWordWrap', input, 'darwin', {
      'editor.toggleWordWrap': [binding]
    })
  expect(wrapsWhenSetTo('Alt+O', optionO)).toBe(true)
  expect(wrapsWhenSetTo('Alt+Z', optionZ('ż'))).toBe(true)
})

it('rejects modifier-only double-tap capture for Plan mode but not other actions', () => {
  const input = { doubleTapModifier: 'Alt' } as const
  expect(keybindingFromInputForAction('chat.toggleCodexPlanMode', input, 'darwin').ok).toBe(false)
  expect(keybindingFromInputForAction('dashboard.toggle', input, 'darwin')).toEqual({
    ok: true,
    value: 'DoubleTap+Alt'
  })
})

import { expect, it } from 'vitest'
import { keybindingFromInput, keybindingFromInputForAction, keyTokenFromInput } from './input'
import { keybindingMatchesAction, keybindingMatchesInput } from './matching'
import { resolveWindowShortcutAction } from './window-shortcut-policy'

it('records a Cmd+Ctrl chord with both modifiers named on every platform', () => {
  const input = { key: 'k', code: 'KeyK', meta: true, control: true, alt: false, shift: false }
  expect(keybindingFromInput(input, 'darwin')).toEqual({ ok: true, value: 'Cmd+Ctrl+K' })
  expect(keybindingFromInput(input, 'win32')).toEqual({ ok: true, value: 'Cmd+Ctrl+K' })
})

it('records and matches a macOS Cmd chord on an accented letter key', () => {
  const cmdOe = { key: 'ö', code: 'Semicolon', meta: true }
  expect(keybindingFromInput(cmdOe, 'darwin')).toEqual({ ok: true, value: 'Mod+Ö' })
  expect(keybindingMatchesInput('Mod+Ö', cmdOe, 'darwin')).toBe(true)
  expect(keybindingMatchesInput('Mod+Semicolon', cmdOe, 'darwin')).toBe(false)
  const cmdSharpS = { key: 'ß', code: 'Minus', meta: true }
  expect(keybindingFromInput(cmdSharpS, 'darwin')).toEqual({ ok: true, value: 'Mod+ß' })
  expect(keybindingMatchesInput('Mod+ß', cmdSharpS, 'darwin')).toBe(true)
  // Option composes å from A, so the chord stays Alt+A.
  const optionA = { key: 'å', code: 'KeyA', alt: true }
  expect(keybindingFromInput(optionA, 'darwin')).toEqual({ ok: true, value: 'Alt+A' })
  expect(keybindingMatchesInput('Alt+A', optionA, 'darwin')).toBe(true)
})

it('keeps accented letters on Windows and Linux on their physical key', () => {
  const ctrlOe = { key: 'ö', code: 'Semicolon', control: true }
  expect(keybindingFromInput(ctrlOe, 'win32')).toEqual({ ok: true, value: 'Mod+Semicolon' })
  expect(keybindingMatchesInput('Mod+Semicolon', ctrlOe, 'win32')).toBe(true)
  // A keybindings.json shared with a Mac still works.
  expect(keybindingMatchesInput('Mod+Ö', ctrlOe, 'win32')).toBe(true)
  // US-International AltGr+P types ö.
  const altGrOe = { key: 'ö', code: 'KeyP', control: true, alt: true }
  expect(keybindingMatchesInput('Mod+Alt+Ö', altGrOe, 'win32')).toBe(false)
})

it('records Home and End chords like the other navigation keys', () => {
  const home = { key: 'Home', code: 'Home', control: true }
  const end = { key: 'End', code: 'End', control: true, shift: true }
  expect(keybindingFromInput(home, 'linux')).toEqual({ ok: true, value: 'Mod+Home' })
  expect(keybindingFromInput(end, 'win32')).toEqual({ ok: true, value: 'Mod+Shift+End' })
})

it('reads a non-Latin Ctrl+letter by its physical key only on Windows and Linux', () => {
  const russianCtrlV = { key: 'м', code: 'KeyV', ctrlKey: true }
  expect(keyTokenFromInput(russianCtrlV, 'win32')).toBe('V')
  expect(keyTokenFromInput(russianCtrlV, 'linux')).toBe('V')
  expect(keyTokenFromInput({ ...russianCtrlV, ctrlKey: false, metaKey: true }, 'darwin')).toBeNull()
  // Dvorak: physical KeyV types k, so the logical letter wins.
  expect(keyTokenFromInput({ key: 'k', code: 'KeyV', ctrlKey: true }, 'win32')).toBe('K')
  // AltGr arrives as Ctrl+Alt and types text.
  expect(keyTokenFromInput({ ...russianCtrlV, altKey: true }, 'win32')).toBeNull()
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

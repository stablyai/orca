import { expect, it } from 'vitest'
import { isShortcutLetterKey, keybindingFromInput } from './input'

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

it('matches a hand-written Ctrl+letter chord by physical key only on non-Latin layouts', () => {
  const russianCtrlV = { key: 'м', code: 'KeyV', ctrlKey: true }
  expect(isShortcutLetterKey(russianCtrlV, 'v', 'win32')).toBe(true)
  expect(isShortcutLetterKey(russianCtrlV, 'v', 'linux')).toBe(true)
  expect(
    isShortcutLetterKey({ ...russianCtrlV, metaKey: true, ctrlKey: false }, 'v', 'darwin')
  ).toBe(false)
  // Dvorak: physical KeyV types k, so the logical letter wins.
  expect(isShortcutLetterKey({ key: 'k', code: 'KeyV', ctrlKey: true }, 'v', 'win32')).toBe(false)
  expect(isShortcutLetterKey({ key: 'k', code: 'KeyV', ctrlKey: true }, 'k', 'win32')).toBe(true)
  // AltGr arrives as Ctrl+Alt and types text.
  expect(isShortcutLetterKey({ ...russianCtrlV, altKey: true }, 'v', 'win32')).toBe(false)
})

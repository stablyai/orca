import { expect, it } from 'vitest'
import { keybindingFromInput, keybindingFromInputForAction, keyTokenFromInput } from './input'
import { keybindingMatchesAction, keybindingMatchesInput } from './matching'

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

it('zooms in with the = key on layouts where it needs Shift', () => {
  // JIS '=' is Shift+Minus and German '=' is Shift+Digit0; Shift is how the layout spells the key.
  expect(
    keybindingMatchesAction(
      'zoom.in',
      { key: '=', code: 'Minus', meta: true, shift: true },
      'darwin'
    )
  ).toBe(true)
  expect(
    keybindingMatchesAction(
      'zoom.in',
      { key: '=', code: 'Digit0', control: true, shift: true },
      'linux'
    )
  ).toBe(true)
  // JIS '+' is Shift+Semicolon and keeps matching through the dedicated binding.
  expect(
    keybindingMatchesAction(
      'zoom.in',
      { key: '+', code: 'Semicolon', meta: true, shift: true },
      'darwin'
    )
  ).toBe(true)
  // US Shift+Minus types '_', which is not the Mod+Equal chord.
  expect(
    keybindingMatchesAction(
      'zoom.in',
      { key: '_', code: 'Minus', meta: true, shift: true },
      'darwin'
    )
  ).toBe(false)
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

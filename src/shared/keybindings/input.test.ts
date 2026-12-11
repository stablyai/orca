import { describe, expect, it } from 'vitest'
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

// Chromium reports AltGr as Ctrl+Alt plus the AltGraph modifier state.
const altGrKeys = [
  { layout: 'es-ES AltGr+` types [', key: '[', code: 'BracketLeft' },
  { layout: 'es-ES AltGr++ types ]', key: ']', code: 'BracketRight' },
  { layout: 'es-ES AltGr+´ types {', key: '{', code: 'Quote' },
  { layout: 'es-ES AltGr+ç types }', key: '}', code: 'Backslash' },
  { layout: 'it-IT AltGr+è types [', key: '[', code: 'BracketLeft' },
  { layout: 'it-IT AltGr+Shift++ types }', key: '}', code: 'BracketRight' },
  { layout: 'de-CH AltGr+ü types [', key: '[', code: 'BracketLeft' },
  { layout: 'de-CH AltGr+¨ types ]', key: ']', code: 'BracketRight' },
  { layout: 'fr-FR AltGr+) types ]', key: ']', code: 'Minus' },
  { layout: 'fr-FR AltGr+= types }', key: '}', code: 'Equal' }
]

describe.each(['win32', 'linux'] as const)('Ctrl+Alt bracket tab chords on %s', (platform) => {
  it.each(altGrKeys)('does not treat $layout as a tab shortcut', ({ key, code }) => {
    const chord = { key, code, ctrlKey: true, altKey: true }
    for (const actionId of ['tab.nextSameType', 'tab.previousSameType'] as const) {
      expect(
        keybindingMatchesAction(actionId, { ...chord, getModifierState: () => true }, platform)
      ).toBe(false)
      expect(keybindingMatchesAction(actionId, { ...chord, altGraph: true }, platform)).toBe(false)
    }
  })

  it.each([
    { layout: 'US', actionId: 'tab.nextSameType', key: ']', code: 'BracketRight' },
    { layout: 'US', actionId: 'tab.previousSameType', key: '[', code: 'BracketLeft' },
    { layout: 'JIS', actionId: 'tab.previousSameType', key: '[', code: 'BracketRight' }
  ] as const)(
    'keeps $layout Ctrl+Alt+$key without AltGraph as $actionId',
    ({ actionId, key, code }) => {
      const chord = { key, code, ctrlKey: true, altKey: true }
      expect(keybindingMatchesAction(actionId, chord, platform)).toBe(true)
      expect(
        keybindingMatchesAction(actionId, { ...chord, getModifierState: () => false }, platform)
      ).toBe(true)
      expect(keybindingMatchesAction(actionId, { ...chord, altGraph: false }, platform)).toBe(true)
    }
  )

  it('still treats a German AltGr+7 brace as text', () => {
    const chord = { key: '{', code: 'Digit7', ctrlKey: true, altKey: true }
    expect(keybindingMatchesAction('tab.previousSameType', chord, platform)).toBe(false)
    const withAltGraph = { ...chord, getModifierState: () => true }
    expect(keybindingMatchesAction('tab.previousSameType', withAltGraph, platform)).toBe(false)
  })
})

it('keeps the macOS Cmd+Option bracket chord', () => {
  const chord = { key: ']', code: 'BracketRight', metaKey: true, altKey: true }
  expect(keybindingMatchesAction('tab.nextSameType', chord, 'darwin')).toBe(true)
  const noAltGraph = { ...chord, getModifierState: () => false }
  expect(keybindingMatchesAction('tab.nextSameType', noAltGraph, 'darwin')).toBe(true)
})

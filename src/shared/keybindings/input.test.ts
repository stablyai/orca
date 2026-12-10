import { afterEach, describe, expect, it } from 'vitest'
import { keybindingFromInput, keybindingFromInputForAction, keyTokenFromInput } from './input'
import { keybindingMatchesAction, keybindingMatchesInput } from './matching'
import { setMacShortcutLayout } from './mac-shortcut-layout'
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

describe('macOS Option shortcut recording and dispatch', () => {
  afterEach(() => setMacShortcutLayout(undefined))

  function useLayoutKey(
    code: string,
    unmodified: string,
    shifted: string,
    command = unmodified,
    commandShifted = shifted
  ): void {
    setMacShortcutLayout({ [code]: { unmodified, shifted, command, commandShifted } })
  }

  it.each([
    // Representative layout lookup paths: punctuation, digit, dead key, unidentified, and NBSP space.
    ['Dvorak', 'KeyZ', ';', ':', '…', 'Alt+Semicolon', 'Alt+Z'],
    ['Dvorak Left', 'KeyP', '6', '^', '§', 'Alt+6', 'Alt+P'],
    ['Colemak', 'KeyK', 'e', 'E', 'Dead', 'Alt+E', 'Alt+K'],
    ['Slovenian QWERTZ', 'KeyZ', 'y', 'Y', 'Unidentified', 'Alt+Y', 'Alt+Z'],
    ['Tibetan QWERTY', 'Quote', ' ', '', '\u00a0', 'Alt+Space', 'Alt+Quote']
  ])('%s %s resolves by layout', (_layout, code, base, shifted, key, binding, competingBinding) => {
    useLayoutKey(code, base, shifted)
    const event = { code, key, altKey: true }
    expect(keybindingFromInputForAction('editor.toggleWordWrap', event, 'darwin')).toEqual({
      ok: true,
      value: binding
    })
    expect(keybindingMatchesInput(binding, event, 'darwin')).toBe(true)
    expect(keybindingMatchesInput(competingBinding, event, 'darwin')).toBe(false)
  })

  it('records Colemak Option+P without dispatching Option+R and suppresses both while refreshing', () => {
    const dom = { code: 'KeyR', key: 'π', altKey: true }
    const input = { code: 'KeyR', key: 'π', alt: true }
    const bindings = { 'app.settings': ['Alt+R'], 'editor.toggleWordWrap': ['Alt+P'] }
    const colemak = {
      KeyR: { unmodified: 'p', shifted: 'P', command: 'p', commandShifted: 'P' },
      KeyS: { unmodified: 'r', shifted: 'R', command: 'r', commandShifted: 'R' }
    }
    setMacShortcutLayout(colemak)
    expect(keybindingMatchesAction('editor.toggleWordWrap', dom, 'darwin', bindings)).toBe(true)
    expect(resolveWindowShortcutAction(input, 'darwin', bindings)).toBeNull()

    setMacShortcutLayout(null)
    expect(keybindingFromInputForAction('app.settings', dom, 'darwin')).toMatchObject({
      ok: false,
      errorCode: 'keyboardLayoutUnavailable'
    })
    expect(keybindingMatchesAction('editor.toggleWordWrap', dom, 'darwin', bindings)).toBe(false)
    expect(resolveWindowShortcutAction(input, 'darwin', bindings)).toBeNull()

    setMacShortcutLayout(colemak)
    expect(keybindingFromInputForAction('app.settings', dom, 'darwin')).toEqual({
      ok: true,
      value: 'Alt+P'
    })
    const saved = { 'app.settings': ['Alt+P'] }
    expect(resolveWindowShortcutAction(input, 'darwin', saved)).toEqual({ type: 'openSettings' })
    expect(
      keybindingMatchesAction(
        'app.settings',
        { code: 'KeyS', key: '®', alt: true },
        'darwin',
        saved
      )
    ).toBe(false)
  })

  it('keeps layout-independent recording during refresh and physical fallback without a provider', () => {
    setMacShortcutLayout(null)
    expect(keybindingFromInput({ code: 'Digit4', key: '{', alt: true }, 'darwin')).toEqual({
      ok: true,
      value: 'Alt+BracketLeft'
    })
    expect(keybindingFromInput({ code: 'F5', key: 'Unidentified', alt: true }, 'darwin')).toEqual({
      ok: true,
      value: 'Alt+F5'
    })
    setMacShortcutLayout(undefined)
    expect(keybindingFromInput({ code: 'KeyR', key: 'π', alt: true }, 'darwin')).toEqual({
      ok: true,
      value: 'Alt+R'
    })
  })

  it('falls back to the physical key when the base character has no token and is unclaimed', () => {
    useLayoutKey('KeyZ', 'я', 'Я')
    const event = { code: 'KeyZ', key: 'ђ', alt: true }
    expect(keybindingFromInput(event, 'darwin')).toEqual({ ok: true, value: 'Alt+Z' })
    expect(keybindingMatchesAction('editor.toggleWordWrap', event, 'darwin')).toBe(true)
  })

  it('resolves the Greek Command layer independently of its typing layer', () => {
    useLayoutKey('KeyQ', ';', ':', 'q', 'Q')
    const option = { code: 'KeyQ', key: '·', alt: true }
    const commandOption = { ...option, key: 'œ', meta: true }
    expect(keybindingFromInput(option, 'darwin')).toEqual({ ok: true, value: 'Alt+Semicolon' })
    expect(keybindingFromInput(commandOption, 'darwin')).toEqual({ ok: true, value: 'Mod+Alt+Q' })
    expect(keybindingMatchesInput('Mod+Alt+Semicolon', commandOption, 'darwin')).toBe(false)
  })

  it('uses the Shift digit on AZERTY number keys unless Option already yields a bindable key', () => {
    useLayoutKey('Digit4', "'", '4')
    const composed = { code: 'Digit4', key: '‘', alt: true, meta: true }
    const bindable = { code: 'Digit4', key: '{', alt: true }
    expect(keybindingFromInput(composed, 'darwin')).toEqual({ ok: true, value: 'Mod+Alt+4' })
    expect(keybindingFromInput(bindable, 'darwin')).toEqual({ ok: true, value: 'Alt+BracketLeft' })
    expect(keybindingMatchesInput('Alt+4', bindable, 'darwin')).toBe(false)
  })

  it('prefers the base token on Shift+Option and uses shifted only when base has no token', () => {
    useLayoutKey('Equal', '=', '+')
    const usShifted = { code: 'Equal', key: '±', alt: true, shift: true }
    expect(keybindingFromInput(usShifted, 'darwin')).toEqual({ ok: true, value: 'Alt+Shift+Equal' })
    expect(keybindingMatchesInput('Alt+Shift+Plus', usShifted, 'darwin')).toBe(false)

    useLayoutKey('Equal', '´', '`')
    const deadBase = { code: 'Equal', key: 'Dead', alt: true, shift: true }
    expect(keybindingFromInput(deadBase, 'darwin')).toEqual({
      ok: true,
      value: 'Alt+Shift+Backquote'
    })
  })

  it('drops colliding physical fallback and keeps Shift+Comma/Period distinct on German', () => {
    setMacShortcutLayout({
      Minus: { unmodified: 'ß', shifted: '?', command: 'ß', commandShifted: '/' },
      Slash: { unmodified: '-', shifted: '_', command: '-', commandShifted: '_' },
      Comma: { unmodified: ',', shifted: ';', command: ',', commandShifted: ',' },
      Period: { unmodified: '.', shifted: ':', command: '.', commandShifted: '.' }
    })
    const optionSharpS = { code: 'Minus', key: '¿', alt: true }
    expect(keybindingFromInput({ code: 'Slash', key: '–', alt: true }, 'darwin')).toEqual({
      ok: true,
      value: 'Alt+Minus'
    })
    expect(keybindingMatchesInput('Alt+Minus', optionSharpS, 'darwin')).toBe(false)
    expect(keybindingFromInput(optionSharpS, 'darwin').ok).toBe(false)

    const optionShiftComma = { code: 'Comma', key: '˛', alt: true, shift: true }
    const optionShiftPeriod = { code: 'Period', key: '÷', alt: true, shift: true }
    expect(keybindingFromInput(optionShiftComma, 'darwin')).toEqual({
      ok: true,
      value: 'Alt+Shift+Comma'
    })
    expect(keybindingFromInput(optionShiftPeriod, 'darwin')).toEqual({
      ok: true,
      value: 'Alt+Shift+Period'
    })
    expect(keybindingMatchesInput('Alt+Shift+Semicolon', optionShiftComma, 'darwin')).toBe(false)
    expect(keybindingMatchesInput('Alt+Shift+Semicolon', optionShiftPeriod, 'darwin')).toBe(false)
  })

  it('does not fold dotless i (Option+Shift+B) to ASCII I before reading the layout', () => {
    useLayoutKey('KeyB', 'b', 'B')
    const input = { code: 'KeyB', key: 'ı', alt: true, shift: true }
    expect(keybindingFromInput(input, 'darwin')).toEqual({ ok: true, value: 'Alt+Shift+B' })
    expect(keybindingMatchesInput('Alt+Shift+I', input, 'darwin')).toBe(false)
  })

  it('uses the layout for Cmd/Ctrl+Option IME Process chords without claiming bare Option keys', () => {
    useLayoutKey('KeyR', 'p', 'P')
    const cmdOption = { code: 'KeyR', key: 'Process', meta: true, alt: true }
    const ctrlOption = { code: 'KeyR', key: 'Process', control: true, alt: true }
    expect(keybindingFromInput(cmdOption, 'darwin')).toEqual({ ok: true, value: 'Mod+Alt+P' })
    expect(keybindingFromInput(ctrlOption, 'darwin')).toEqual({ ok: true, value: 'Ctrl+Alt+P' })
    expect(keyTokenFromInput({ code: 'KeyR', key: 'Process', alt: true }, 'darwin')).toBeNull()
    expect(keyTokenFromInput({ code: 'Space', key: 'Process', alt: true }, 'darwin')).toBeNull()

    setMacShortcutLayout(null)
    expect(keybindingFromInput(cmdOption, 'darwin')).toMatchObject({
      ok: false,
      errorCode: 'keyboardLayoutUnavailable'
    })
  })
})

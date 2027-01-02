import { afterEach, describe, expect, it } from 'vitest'
import {
  keybindingFromInput,
  keybindingFromInputForAction,
  keyTokenFromInput,
  shouldUseNonLatinShortcutPhysicalFallback
} from './input'
import { findKeybindingConflicts } from './formatting'
import { digitFromInput, keybindingMatchesAction, keybindingMatchesInput } from './matching'
import { setMacShortcutLayout } from './mac-shortcut-layout'
import type { KeybindingInput } from './types'
import { resolveWindowShortcutAction } from './window-shortcut-policy'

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
  // Latin layouts keep the logical letter: Dvorak k on KeyV, ABC m, German ü.
  expect(keyTokenFromInput({ key: 'k', code: 'KeyV', ctrlKey: true }, 'darwin')).toBe('K')
  expect(keyTokenFromInput({ key: 'm', code: 'KeyM', ctrlKey: true }, 'darwin')).toBe('M')
  expect(keyTokenFromInput({ key: 'ü', code: 'BracketLeft', ctrlKey: true }, 'darwin')).toBe('Ü')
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
    // Representative layout lookup paths: digit, dead key, unidentified, and NBSP space.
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

  it('gives Dvorak Alt+Z to the key labelled Z only', () => {
    setMacShortcutLayout({
      KeyZ: { unmodified: ';', shifted: ':', command: ';', commandShifted: ':' },
      Slash: { unmodified: 'z', shifted: 'Z', command: 'z', commandShifted: 'Z' }
    })
    const semicolon = { code: 'KeyZ', key: '…', altKey: true }
    expect(keybindingFromInputForAction('editor.toggleWordWrap', semicolon, 'darwin')).toEqual({
      ok: true,
      value: 'Alt+Semicolon'
    })
    expect(keybindingMatchesInput('Alt+Semicolon', semicolon, 'darwin')).toBe(true)
    expect(keybindingMatchesInput('Alt+Z', semicolon, 'darwin')).toBe(false)
    expect(
      keybindingMatchesInput('Alt+Z', { code: 'Slash', key: 'Ω', altKey: true }, 'darwin')
    ).toBe(true)
  })

  it('records Colemak Option+P without dispatching Option+R and keeps physical matching while the layout is unknown', () => {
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

    setMacShortcutLayout(undefined)
    expect(keybindingFromInputForAction('app.settings', dom, 'darwin')).toEqual({
      ok: true,
      value: 'Alt+R'
    })
    expect(keybindingMatchesAction('editor.toggleWordWrap', dom, 'darwin', bindings)).toBe(false)
    expect(resolveWindowShortcutAction(input, 'darwin', bindings)).toEqual({ type: 'openSettings' })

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

  it('falls back to the physical key when the base character has no token and is unclaimed', () => {
    useLayoutKey('KeyZ', 'я', 'Я')
    const event = { code: 'KeyZ', key: 'ђ', alt: true }
    expect(keybindingFromInput(event, 'darwin')).toEqual({ ok: true, value: 'Alt+Z' })
    expect(keybindingMatchesAction('editor.toggleWordWrap', event, 'darwin')).toBe(true)

    // Thai labels its 2 key with a slash.
    useLayoutKey('Digit2', '/', '๑')
    expect(digitFromInput({ code: 'Digit2', key: '÷', alt: true }, 'darwin')).toBe('2')
  })

  it('resolves the Greek Command layer independently of its typing layer', () => {
    useLayoutKey('KeyQ', ';', ':', 'q', 'Q')
    const option = { code: 'KeyQ', key: '·', alt: true }
    const commandOption = { ...option, key: 'œ', meta: true }
    expect(keybindingFromInput(option, 'darwin')).toEqual({ ok: true, value: 'Alt+Q' })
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

    setMacShortcutLayout({
      Equal: { unmodified: '´', shifted: '`', command: '´', commandShifted: '`' },
      Minus: { unmodified: '=', shifted: '+', command: '=', commandShifted: '+' }
    })
    const deadBase = { code: 'Equal', key: 'Dead', alt: true, shift: true }
    expect(keybindingFromInput(deadBase, 'darwin')).toEqual({
      ok: true,
      value: 'Alt+Shift+Backquote'
    })
  })

  it('keeps unlabelled brackets on their position, drops colliding fallback and keeps Shift+Comma/Period distinct on German', () => {
    setMacShortcutLayout({
      Minus: { unmodified: 'ß', shifted: '?', command: 'ß', commandShifted: '/' },
      Slash: { unmodified: '-', shifted: '_', command: '-', commandShifted: '_' },
      Comma: { unmodified: ',', shifted: ';', command: ',', commandShifted: ',' },
      Period: { unmodified: '.', shifted: ':', command: '.', commandShifted: '.' },
      BracketLeft: { unmodified: 'ü', shifted: 'Ü', command: 'ü', commandShifted: 'Ü' },
      BracketRight: { unmodified: '+', shifted: '*', command: '+', commandShifted: '*' }
    })
    const plus = { code: 'BracketRight', key: '±', alt: true, meta: true }
    expect(keybindingMatchesInput('Mod+Alt+BracketRight', plus, 'darwin')).toBe(true)
    expect(keybindingFromInput(plus, 'darwin')).toEqual({
      ok: true,
      value: 'Mod+Alt+BracketRight'
    })
    expect(
      findKeybindingConflicts('darwin', { 'tab.close': ['Mod+Alt+BracketRight'] })
    ).toContainEqual(
      expect.objectContaining({
        actionIds: expect.arrayContaining(['tab.close', 'tab.nextSameType'])
      })
    )
    const umlaut = { code: 'BracketLeft', key: '•', alt: true, meta: true }
    expect(keybindingMatchesInput('Mod+Alt+BracketLeft', umlaut, 'darwin')).toBe(true)

    const optionSharpS = { code: 'Minus', key: '¿', alt: true }
    expect(keybindingFromInput({ code: 'Slash', key: '–', alt: true }, 'darwin')).toEqual({
      ok: true,
      value: 'Alt+Slash'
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
  })
})

import { expect, it } from 'vitest'
import {
  keybindingFromInput,
  keybindingFromInputForAction,
  keyTokenFromInput,
  shouldUseNonLatinShortcutPhysicalFallback
} from './input'
import { keybindingMatchesAction, keybindingMatchesInput } from './matching'
import type { KeybindingInput } from './types'

it('records function keys without turning text editing into editor commands', () => {
  const capture = (key: string, shift = false) =>
    keybindingFromInputForAction('editor.findNext', { key, shift }, 'linux')
  expect(capture('F12')).toEqual({ ok: true, value: 'F12' })
  expect(capture('F3', true)).toEqual({ ok: true, value: 'Shift+F3' })
  for (const key of ['Enter', 'Tab', 'Backspace', 'Delete', 'x']) {
    expect(capture(key)).toMatchObject({ ok: false, errorCode: 'modifierRequired' })
  }
})

it('keeps macOS text and menu shortcuts out of file editor remaps', () => {
  const optionA = { key: 'å', code: 'KeyA', alt: true }
  for (const input of [optionA, { key: 'v', meta: true }]) {
    expect(keybindingFromInputForAction('editor.findNext', input, 'darwin')).toMatchObject({
      ok: false,
      errorCode: 'reservedEditorShortcut'
    })
  }
  expect(
    keybindingFromInputForAction(
      'editor.formatDocument',
      { key: 'F', alt: true, shift: true },
      'darwin'
    )
  ).toEqual({ ok: true, value: 'Alt+Shift+F' })
})

it('rejects text-producing Alt remaps without losing non-Latin Ctrl shortcuts', () => {
  for (const platform of ['win32', 'linux'] as const) {
    const capture = (input: KeybindingInput) =>
      keybindingFromInputForAction('editor.findNext', input, platform)
    const letter = { key: 'ф', code: 'KeyA' }
    expect(capture({ ...letter, alt: true })).toMatchObject({
      ok: false,
      errorCode: 'reservedEditorShortcut'
    })
    expect(capture({ ...letter, control: true })).toEqual({ ok: true, value: 'Mod+A' })
    expect(capture({ key: 'a', code: 'KeyA', alt: true })).toEqual({ ok: true, value: 'Alt+A' })
    expect(capture({ key: 'F6', altGraph: true }).ok).toBe(false)
    expect(capture({ key: 'F6', keyCode: 229 }).ok).toBe(false)
  }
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

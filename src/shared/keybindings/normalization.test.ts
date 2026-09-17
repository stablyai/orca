import { expect, it } from 'vitest'
import {
  normalizeKeybinding,
  normalizeKeybindingArrayWithOptions,
  normalizeKeybindingListForAction,
  normalizeKeybindingWithOptions
} from './normalization'

it('accepts literal + and , keys in bindings, lists and arrays', () => {
  expect(normalizeKeybinding('Mod++')).toEqual({ ok: true, value: 'Mod+Plus' })
  expect(normalizeKeybinding('Ctrl + Shift + +')).toEqual({ ok: true, value: 'Ctrl+Shift+Plus' })
  expect(
    normalizeKeybindingArrayWithOptions(['Ctrl+,', 'Mod++, Mod+ ,, Ctrl+Shift+,', 'Mod+K'])
  ).toEqual(['Ctrl+Comma', 'Mod+Plus', 'Mod+Comma', 'Ctrl+Shift+Comma', 'Mod+K'])
})

it('keeps lenient typos like Mod++K loading and rejects ambiguous trailing commas', () => {
  expect(normalizeKeybindingArrayWithOptions(['Mod++K', 'Mod+K+, Mod+P'])).toEqual([
    'Mod+K',
    'Mod+P'
  ])
  for (const list of ['Mod++,', 'Mod+,,', 'Mod+K,']) {
    expect(normalizeKeybindingArrayWithOptions([list])).toMatchObject({
      errorCode: 'invalidFormat'
    })
  }
})

it('allows Shift-only navigation keys for scoped bare-key opt-ins', () => {
  const navigationKeys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown']

  for (const key of navigationKeys) {
    expect(normalizeKeybindingWithOptions(`Shift+${key}`)).toMatchObject({ ok: false })
    expect(normalizeKeybindingWithOptions(`Shift+${key}`, { allowBareKeybindings: true })).toEqual({
      ok: true,
      value: `Shift+${key}`
    })
    expect(normalizeKeybindingListForAction('editor.previousChange', `Shift+${key}`)).toEqual([
      `Shift+${key}`
    ])
  }

  for (const key of ['Backspace', 'Delete', 'Enter', 'Escape', 'Tab', 'A', '1', 'Slash']) {
    expect(normalizeKeybindingWithOptions(`Shift+${key}`, { allowBareKeybindings: true })).toMatchObject({
      ok: false
    })
  }
})

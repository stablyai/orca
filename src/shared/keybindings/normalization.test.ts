import { expect, it } from 'vitest'
import { normalizeKeybinding, normalizeKeybindingArrayWithOptions } from './normalization'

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

it.each([
  ['Mod+{', 'Mod+Shift+BracketLeft'],
  ['Mod+Shift+{', 'Mod+Shift+BracketLeft'],
  ['Mod + Shift + {', 'Mod+Shift+BracketLeft'],
  ['Mod+}', 'Mod+Shift+BracketRight'],
  ['Ctrl+Alt+}', 'Ctrl+Alt+Shift+BracketRight'],
  ['Mod+[', 'Mod+BracketLeft'],
  ['Mod+]', 'Mod+BracketRight'],
  ['Mod+Shift+[', 'Mod+Shift+BracketLeft'],
  ['Mod+BracketLeft', 'Mod+BracketLeft']
])('normalizes %s to %s', (binding, expected) => {
  expect(normalizeKeybinding(binding)).toEqual({ ok: true, value: expected })
})

it('collapses { and Shift+{ into one binding in a list', () => {
  expect(normalizeKeybindingArrayWithOptions(['Mod+{, Mod+Shift+{', 'Mod+['])).toEqual([
    'Mod+Shift+BracketLeft',
    'Mod+BracketLeft'
  ])
})

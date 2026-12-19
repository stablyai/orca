import { expect, it } from 'vitest'
import {
  normalizeKeybinding,
  normalizeKeybindingArrayForAction,
  normalizeKeybindingArrayWithOptions,
  normalizeKeybindingListForAction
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

it('allows bare and Shift function keys for voice.dictation while blocking non-function bare keys', () => {
  expect(normalizeKeybindingListForAction('voice.dictation', 'F20')).toEqual(['F20'])
  expect(normalizeKeybindingListForAction('voice.dictation', 'F13')).toEqual(['F13'])
  expect(normalizeKeybindingListForAction('voice.dictation', 'F24')).toEqual(['F24'])
  expect(normalizeKeybindingListForAction('voice.dictation', 'Shift+F20')).toEqual(['Shift+F20'])
  expect(normalizeKeybindingArrayForAction('voice.dictation', ['F13', 'Shift+F24'])).toEqual([
    'F13',
    'Shift+F24'
  ])

  for (const rejected of [
    'Enter',
    'Backspace',
    'Delete',
    'Escape',
    'Tab',
    'ArrowDown',
    'PageUp',
    'A',
    'Shift+A'
  ]) {
    expect(normalizeKeybindingListForAction('voice.dictation', rejected)).toMatchObject({
      ok: false,
      errorCode: 'modifierRequired'
    })
  }

  expect(normalizeKeybindingListForAction('fileExplorer.delete', 'Delete')).toEqual(['Delete'])
  expect(normalizeKeybindingListForAction('fileExplorer.delete', 'Backspace')).toEqual([
    'Backspace'
  ])
  expect(normalizeKeybindingListForAction('editor.nextChange', 'F7')).toEqual(['F7'])
  expect(normalizeKeybindingListForAction('editor.nextChange', 'Shift+F7')).toEqual(['Shift+F7'])

  const nonDictationGlobalActions: readonly ('app.settings' | 'view.tasks')[] = [
    'app.settings',
    'view.tasks'
  ]
  for (const actionId of nonDictationGlobalActions) {
    expect(normalizeKeybindingListForAction(actionId, 'F20')).toMatchObject({
      ok: false,
      errorCode: 'modifierRequired'
    })
  }
})

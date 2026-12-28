import { expect, it } from 'vitest'
import { bindingsOverlap, isKeybindingPotentialTerminalConflict } from './effective'
import { getKeybindingDefinition } from './definitions'
import { keybindingFromInputForAction } from './input'
import { keybindingMatchesAction } from './matching'
import {
  normalizeKeybinding,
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

it('allows single-key bindings like e only on scoped worktreeList actions', () => {
  expect(normalizeKeybindingListForAction('workspace.create', 'e')).toMatchObject({
    errorCode: 'modifierRequired'
  })
  expect(normalizeKeybindingListForAction('editor.previousChange', 'e')).toMatchObject({
    errorCode: 'modifierRequired'
  })
  expect(normalizeKeybindingListForAction('workspace.moveToDone', 'e')).toEqual(['E'])
  expect(
    keybindingFromInputForAction('workspace.moveToStatus', { key: 's', code: 'KeyS' }, 'linux')
  ).toEqual({ ok: true, value: 'S' })

  const overrides = { 'workspace.moveToDone': ['e'] }
  expect(
    keybindingMatchesAction('workspace.moveToDone', { key: 'e', code: 'KeyE' }, 'linux', overrides)
  ).toBe(true)
  expect(
    keybindingMatchesAction(
      'workspace.moveToDone',
      { key: 'e', code: 'KeyE' },
      'linux',
      overrides,
      {
        context: 'terminal',
        terminalShortcutPolicy: 'orca-first'
      }
    )
  ).toBe(false)
  const doneDef = getKeybindingDefinition('workspace.moveToDone')
  const statusDef = getKeybindingDefinition('workspace.moveToStatus')
  const focusListDef = getKeybindingDefinition('sidebar.focusWorktreeList')
  expect(doneDef).not.toBeNull()
  expect(statusDef).not.toBeNull()
  expect(focusListDef).not.toBeNull()
  expect(doneDef && isKeybindingPotentialTerminalConflict(doneDef)).toBe(false)
  expect(
    doneDef &&
      focusListDef &&
      bindingsOverlap(doneDef, 'Mod+Shift+0', focusListDef, 'Mod+Shift+0', 'linux')
  ).toBe(true)
  expect(doneDef && statusDef && bindingsOverlap(doneDef, 'E', statusDef, 'E', 'linux')).toBe(true)
})

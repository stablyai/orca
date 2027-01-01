import { describe, expect, it } from 'vitest'
import {
  getActiveKeybindingsInContext,
  keybindingIsActiveInContext,
  normalizeTerminalFirstShortcutExceptions
} from './effective'
import { keybindingMatchesAction } from './matching'
import type { KeybindingInput, KeybindingMatchOptions } from './types'
import { DEFINITIONS_BY_ID } from './definitions'

const newTerminal = DEFINITIONS_BY_ID.get('tab.newTerminal')!
const closeTab = DEFINITIONS_BY_ID.get('tab.close')!
const cmdT: KeybindingInput = { key: 't', code: 'KeyT', metaKey: true }

describe('terminal-first shortcut exceptions', () => {
  it('keeps shortcuts active in terminals by default and under orca-first', () => {
    expect(keybindingIsActiveInContext(newTerminal, { context: 'terminal' })).toBe(true)
    expect(
      keybindingIsActiveInContext(newTerminal, {
        context: 'terminal',
        terminalShortcutPolicy: 'orca-first'
      })
    ).toBe(true)
    expect(
      keybindingMatchesAction('tab.newTerminal', cmdT, 'darwin', undefined, {
        context: 'terminal',
        terminalShortcutPolicy: 'orca-first'
      })
    ).toBe(true)
  })

  it('disables conflicting shortcuts in terminals under terminal-first with no exceptions', () => {
    const options: KeybindingMatchOptions = {
      context: 'terminal',
      terminalShortcutPolicy: 'terminal-first'
    }
    expect(keybindingIsActiveInContext(newTerminal, options)).toBe(false)
    expect(getActiveKeybindingsInContext(newTerminal, 'darwin', undefined, options)).toEqual([])
    expect(keybindingMatchesAction('tab.newTerminal', cmdT, 'darwin', undefined, options)).toBe(
      false
    )
  })

  it('lets an explicit exception restore one shortcut while others stay disabled', () => {
    const options: KeybindingMatchOptions = {
      context: 'terminal',
      terminalShortcutPolicy: 'terminal-first',
      terminalFirstShortcutExceptions: ['tab.newTerminal']
    }
    expect(keybindingIsActiveInContext(newTerminal, options)).toBe(true)
    expect(getActiveKeybindingsInContext(newTerminal, 'darwin', undefined, options)).toEqual([
      'Mod+T'
    ])
    expect(keybindingMatchesAction('tab.newTerminal', cmdT, 'darwin', undefined, options)).toBe(
      true
    )
    expect(keybindingIsActiveInContext(closeTab, options)).toBe(false)
    expect(keybindingMatchesAction('tab.close', cmdT, 'darwin', undefined, options)).toBe(false)
  })

  it('ignores exceptions outside terminal context and when the policy is orca-first', () => {
    expect(
      keybindingIsActiveInContext(newTerminal, {
        context: 'app',
        terminalShortcutPolicy: 'terminal-first',
        terminalFirstShortcutExceptions: []
      })
    ).toBe(true)
    expect(
      keybindingIsActiveInContext(newTerminal, {
        context: 'terminal',
        terminalShortcutPolicy: 'orca-first',
        terminalFirstShortcutExceptions: []
      })
    ).toBe(true)
  })

  it('normalizes stored exceptions to known, unique action ids', () => {
    expect(
      normalizeTerminalFirstShortcutExceptions([
        'tab.newTerminal',
        'not.an.action',
        42,
        'tab.newTerminal',
        'tab.close'
      ])
    ).toEqual(['tab.newTerminal', 'tab.close'])
    expect(normalizeTerminalFirstShortcutExceptions(undefined)).toEqual([])
    expect(normalizeTerminalFirstShortcutExceptions('tab.newTerminal')).toEqual([])
    expect(normalizeTerminalFirstShortcutExceptions({ 0: 'tab.newTerminal' })).toEqual([])
  })
})

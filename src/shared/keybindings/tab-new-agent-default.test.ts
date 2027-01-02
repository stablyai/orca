import { describe, expect, it } from 'vitest'
import { getKeybindingDefinition } from './definitions'
import { findKeybindingConflicts } from './formatting'
import { keybindingMatchesAction } from './matching'

describe('tab.newAgent default keybinding', () => {
  it('is bound on Windows and Linux as well as macOS', () => {
    const definition = getKeybindingDefinition('tab.newAgent')
    expect(definition?.defaultBindings).toEqual({
      darwin: ['Mod+Alt+T'],
      linux: ['Mod+Shift+K'],
      win32: ['Mod+Shift+K']
    })
  })

  it('has no default conflicts on macOS, Linux, or Windows including main-process interception', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      expect(
        findKeybindingConflicts(
          platform,
          {},
          {
            relevantActionIds: ['tab.newAgent'],
            includeMainProcessInterception: true
          }
        )
      ).toEqual([])
    }
  })

  it('opens a new agent tab with Ctrl+Shift+K on Windows and Linux', () => {
    for (const platform of ['linux', 'win32'] as const) {
      expect(
        keybindingMatchesAction(
          'tab.newAgent',
          { key: 'K', code: 'KeyK', ctrlKey: true, shiftKey: true },
          platform
        )
      ).toBe(true)
    }
  })
})

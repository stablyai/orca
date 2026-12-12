import { describe, expect, it } from 'vitest'
import { getKeybindingDefinition } from './definitions'
import { findKeybindingConflicts } from './formatting'
import { keybindingMatchesAction } from './matching'

describe('tab.openGitGraph keybinding invariants', () => {
  it('registers as a tabs-scoped action with unbound defaults and zero conflicts across platforms', () => {
    const definition = getKeybindingDefinition('tab.openGitGraph')
    expect(definition).toMatchObject({
      id: 'tab.openGitGraph',
      group: 'Tabs',
      scope: 'tabs',
      defaultBindings: {
        darwin: [],
        linux: [],
        win32: []
      }
    })

    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      expect(
        findKeybindingConflicts(
          platform,
          {},
          {
            relevantActionIds: ['tab.openGitGraph'],
            includeMainProcessInterception: true
          }
        )
      ).toEqual([])
    }
  })

  it('honors user rebindings and stays unbound by default', () => {
    const overrides = { 'tab.openGitGraph': ['Mod+Shift+G'] }
    expect(
      keybindingMatchesAction(
        'tab.openGitGraph',
        { key: 'g', code: 'KeyG', metaKey: true, shiftKey: true },
        'darwin',
        overrides
      )
    ).toBe(true)
    expect(
      keybindingMatchesAction(
        'tab.openGitGraph',
        { key: 'g', code: 'KeyG', metaKey: true, shiftKey: true },
        'darwin',
        {}
      )
    ).toBe(false)
  })
})

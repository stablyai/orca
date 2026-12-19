import { describe, expect, it } from 'vitest'
import { KEYBINDING_DEFINITIONS } from './definitions'
import { getDefaultBindings, getEffectiveKeybindingsForAction } from './effective'
import { findKeybindingConflicts } from './formatting'
import { keybindingMatchesAction } from './matching'
import type { KeybindingPlatform } from './types'

const PLATFORMS: readonly KeybindingPlatform[] = ['darwin', 'linux', 'win32']

describe('editor.copyPath and editor.copyRelativePath keybinding definitions', () => {
  it('registers both actions in the Editors group with editor scope', () => {
    const copyPath = KEYBINDING_DEFINITIONS.find((entry) => entry.id === 'editor.copyPath')
    const copyRelativePath = KEYBINDING_DEFINITIONS.find(
      (entry) => entry.id === 'editor.copyRelativePath'
    )

    expect(copyPath).toMatchObject({
      id: 'editor.copyPath',
      title: 'Copy Path',
      group: 'Editors',
      scope: 'editor'
    })
    expect(copyRelativePath).toMatchObject({
      id: 'editor.copyRelativePath',
      title: 'Copy Relative Path',
      group: 'Editors',
      scope: 'editor'
    })
  })

  it('ships both actions unbound by default across darwin, linux, and win32', () => {
    const copyPath = KEYBINDING_DEFINITIONS.find((entry) => entry.id === 'editor.copyPath')
    const copyRelativePath = KEYBINDING_DEFINITIONS.find(
      (entry) => entry.id === 'editor.copyRelativePath'
    )

    expect(copyPath).toBeDefined()
    expect(copyRelativePath).toBeDefined()
    if (!copyPath || !copyRelativePath) {
      return
    }

    for (const platform of PLATFORMS) {
      expect(getDefaultBindings(copyPath, platform)).toEqual([])
      expect(getDefaultBindings(copyRelativePath, platform)).toEqual([])
      expect(getEffectiveKeybindingsForAction('editor.copyPath', platform)).toEqual([])
      expect(getEffectiveKeybindingsForAction('editor.copyRelativePath', platform)).toEqual([])
    }
  })

  it('matches custom user overrides via keybindingMatchesAction and stays inert while unbound', () => {
    expect(
      keybindingMatchesAction(
        'editor.copyPath',
        { key: 'c', code: 'KeyC', metaKey: true, altKey: true },
        'darwin'
      )
    ).toBe(false)
    expect(
      keybindingMatchesAction(
        'editor.copyRelativePath',
        { key: 'c', code: 'KeyC', metaKey: true, altKey: true, shiftKey: true },
        'darwin'
      )
    ).toBe(false)

    const overrides = {
      'editor.copyPath': ['Mod+Alt+P'],
      'editor.copyRelativePath': ['Mod+Alt+Shift+C']
    }

    expect(
      keybindingMatchesAction(
        'editor.copyPath',
        { key: 'p', code: 'KeyP', metaKey: true, altKey: true },
        'darwin',
        overrides
      )
    ).toBe(true)
    expect(
      keybindingMatchesAction(
        'editor.copyRelativePath',
        { key: 'c', code: 'KeyC', metaKey: true, altKey: true, shiftKey: true },
        'darwin',
        overrides
      )
    ).toBe(true)

    for (const platform of ['linux', 'win32'] satisfies readonly KeybindingPlatform[]) {
      expect(
        keybindingMatchesAction(
          'editor.copyPath',
          { key: 'p', code: 'KeyP', ctrlKey: true, altKey: true },
          platform,
          overrides
        )
      ).toBe(true)
      expect(
        keybindingMatchesAction(
          'editor.copyRelativePath',
          { key: 'c', code: 'KeyC', ctrlKey: true, altKey: true, shiftKey: true },
          platform,
          overrides
        )
      ).toBe(true)
    }
  })

  it('introduces zero default keybinding conflicts across darwin, linux, and win32', () => {
    for (const platform of PLATFORMS) {
      expect(
        findKeybindingConflicts(
          platform,
          {},
          {
            relevantActionIds: ['editor.copyPath', 'editor.copyRelativePath'],
            includeMainProcessInterception: true
          }
        )
      ).toEqual([])
    }
  })
})

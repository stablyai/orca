import { describe, expect, it } from 'vitest'
import { findKeybindingConflicts } from './formatting'
import { keybindingMatchesAction } from './matching'

describe('chat.focusComposer keybinding invariants', () => {
  it('has no default conflicts on macOS, Linux, or Windows including main-process interception', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      expect(
        findKeybindingConflicts(
          platform,
          {},
          {
            relevantActionIds: ['chat.focusComposer'],
            includeMainProcessInterception: true
          }
        )
      ).toEqual([])
    }
  })

  it('matches Cmd+Shift+L on macOS and Ctrl+Shift+L on Linux/Windows', () => {
    expect(
      keybindingMatchesAction(
        'chat.focusComposer',
        { key: 'L', code: 'KeyL', metaKey: true, shiftKey: true },
        'darwin'
      )
    ).toBe(true)
    expect(
      keybindingMatchesAction(
        'chat.focusComposer',
        { key: 'L', code: 'KeyL', ctrlKey: true, shiftKey: true },
        'darwin'
      )
    ).toBe(false)
    for (const platform of ['linux', 'win32'] as const) {
      expect(
        keybindingMatchesAction(
          'chat.focusComposer',
          { key: 'L', code: 'KeyL', ctrlKey: true, shiftKey: true },
          platform
        )
      ).toBe(true)
    }
  })

  it('does not fire for the plain letter or the Mod+L chord other actions own', () => {
    expect(
      keybindingMatchesAction('chat.focusComposer', { key: 'l', code: 'KeyL' }, 'darwin')
    ).toBe(false)
    expect(
      keybindingMatchesAction(
        'chat.focusComposer',
        { key: 'l', code: 'KeyL', metaKey: true },
        'darwin'
      )
    ).toBe(false)
  })
})

import { describe, expect, it } from 'vitest'
import { findKeybindingConflicts } from './formatting'
import { keybindingMatchesAction } from './matching'
import { normalizeKeybindingListForAction } from './normalization'

describe('chat.addSelectionToChat keybinding invariants', () => {
  it('accepts a bare letter only for the action that opts in, and never with Shift', () => {
    expect(normalizeKeybindingListForAction('chat.addSelectionToChat', 'r')).toEqual(['R'])
    expect(normalizeKeybindingListForAction('chat.addSelectionToChat', 'Shift+R')).toMatchObject({
      errorCode: 'modifierRequired'
    })
    expect(normalizeKeybindingListForAction('chat.find', 'R')).toMatchObject({
      errorCode: 'modifierRequired'
    })
    // Bare navigation keys are a separate opt-in that still refuses letters.
    expect(normalizeKeybindingListForAction('fileExplorer.delete', 'R')).toMatchObject({
      errorCode: 'modifierRequired'
    })
  })

  it('matches the bare key and leaves its chords to their owners', () => {
    expect(
      keybindingMatchesAction('chat.addSelectionToChat', { key: 'r', code: 'KeyR' }, 'darwin')
    ).toBe(true)
    expect(
      keybindingMatchesAction(
        'chat.addSelectionToChat',
        { key: 'r', code: 'KeyR', metaKey: true },
        'darwin'
      )
    ).toBe(false)
    expect(
      keybindingMatchesAction(
        'chat.addSelectionToChat',
        { key: 'r', code: 'KeyR', ctrlKey: true },
        'linux'
      )
    ).toBe(false)
    expect(
      keybindingMatchesAction(
        'chat.addSelectionToChat',
        { key: 'R', code: 'KeyR', shiftKey: true },
        'win32'
      )
    ).toBe(false)
  })

  it('reports a rebind onto a chord of the Markdown preview or the item page, where the offer also shows', () => {
    const conflictsFor = (binding: string) =>
      findKeybindingConflicts(
        'darwin',
        { 'chat.addSelectionToChat': [binding] },
        { relevantActionIds: ['chat.addSelectionToChat'] }
      )
    expect(conflictsFor('Mod+Shift+A')).toEqual([
      { binding: 'Mod+Shift+A', actionIds: ['editor.addReviewNote', 'chat.addSelectionToChat'] }
    ])
    expect(conflictsFor('Mod+Alt+ArrowDown')).toEqual([
      { binding: 'Mod+Alt+ArrowDown', actionIds: ['chat.addSelectionToChat', 'botItem.next'] }
    ])
  })

  it('has no default conflicts on macOS, Linux, or Windows including main-process interception', () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      expect(
        findKeybindingConflicts(
          platform,
          {},
          {
            relevantActionIds: ['chat.addSelectionToChat'],
            includeMainProcessInterception: true
          }
        )
      ).toEqual([])
    }
  })
})

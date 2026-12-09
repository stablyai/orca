import { describe, expect, it } from 'vitest'
import { findKeybindingConflicts } from './formatting'

const GRID_ACTIONS = [
  'gridView.activateLeft',
  'gridView.activateRight',
  'gridView.activateUp',
  'gridView.activateDown',
  'gridView.toggleFocus',
  'gridView.focusCellByIndex',
  'gridView.close'
] as const

describe('grid view keybinding conflicts', () => {
  it('accepts the grid arrows sharing chords with worktree history and bot items', () => {
    for (const includeMainProcessInterception of [false, true]) {
      expect(
        findKeybindingConflicts(
          'darwin',
          {},
          { relevantActionIds: GRID_ACTIONS, includeMainProcessInterception }
        )
      ).toEqual([])
    }
  })

  it('reports a grid arrow remapped onto another workbench chord', () => {
    expect(
      findKeybindingConflicts(
        'darwin',
        { 'gridView.activateLeft': ['Mod+T'] },
        { includeMainProcessInterception: true }
      )
    ).toEqual([{ binding: 'Mod+T', actionIds: ['tab.newTerminal', 'gridView.activateLeft'] }])
  })

  it('still reports two grid arrows on one chord, and the overlaps the grid takes no part in', () => {
    const twoArrows = findKeybindingConflicts('darwin', {
      'gridView.activateUp': ['Mod+Alt+ArrowLeft']
    })
    expect(twoArrows.some((conflict) => conflict.actionIds.includes('gridView.activateUp'))).toBe(
      true
    )
    expect(
      findKeybindingConflicts('darwin', { 'worktree.history.back': ['Mod+Alt+ArrowUp'] })
    ).toEqual([
      { binding: 'Mod+Alt+ArrowUp', actionIds: ['worktree.history.back', 'botItem.previous'] }
    ])
  })
})

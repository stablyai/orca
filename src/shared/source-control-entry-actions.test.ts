import { describe, expect, it } from 'vitest'
import type { GitStatusEntry } from './git/status/git-status-types'
import {
  canOpenWorkingTreeStatusEntry,
  getUnstagedDeletedPaths
} from './source-control/listing/source-control-entry-actions'

describe('canOpenWorkingTreeStatusEntry', () => {
  it('hides a staged row when the same path is deleted from the working tree', () => {
    const staged: GitStatusEntry = { path: 'notes.md', status: 'modified', area: 'staged' }
    const unstagedDeletion: GitStatusEntry = {
      path: 'notes.md',
      status: 'deleted',
      area: 'unstaged'
    }

    const unstagedDeletedPaths = getUnstagedDeletedPaths([staged, unstagedDeletion])

    expect(canOpenWorkingTreeStatusEntry(staged, unstagedDeletedPaths)).toBe(false)
    expect(canOpenWorkingTreeStatusEntry(staged, getUnstagedDeletedPaths([staged]))).toBe(true)
  })
})

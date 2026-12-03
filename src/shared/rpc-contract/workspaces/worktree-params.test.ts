import { describe, expect, it } from 'vitest'
import { WorktreeSet } from './worktree-params'

const set = (agentTaskGroups: unknown) =>
  WorktreeSet.safeParse({ worktree: 'id:repo::/w', agentTaskGroups })

describe('worktree.set task groups', () => {
  it('refuses a malformed set instead of reading it as a clear', () => {
    expect(set({}).success).toBe(false)
    expect(set({ groups: 'x' }).success).toBe(false)
    expect(set({ groups: [{ id: '', name: '' }], groupIdByTabId: {} }).success).toBe(false)
  })

  it('accepts a valid set, an emptied set, and an explicit clear', () => {
    expect(
      set({ groups: [{ id: 'g1', name: 'stage4', createdAt: 0 }], groupIdByTabId: {} }).success
    ).toBe(true)
    expect(set({ groups: [], groupIdByTabId: {} }).success).toBe(true)
    expect(set(null).success).toBe(true)
  })
})

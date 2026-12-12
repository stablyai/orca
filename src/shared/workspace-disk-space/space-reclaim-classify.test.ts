import { describe, expect, it } from 'vitest'
import {
  classifySpaceReclaimWorktree,
  isLowDisk,
  type SpaceReclaimWorktreeInput
} from './space-reclaim-classify'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 5)
const CLEAN = { dirty: false, unpushedCommits: 0 }

function input(overrides: Partial<SpaceReclaimWorktreeInput>): SpaceReclaimWorktreeInput {
  return {
    managed: true,
    isMainWorktree: false,
    git: CLEAN,
    lastActivityAt: NOW - 10 * DAY,
    now: NOW,
    idleDays: 7,
    ...overrides
  }
}

describe('classifySpaceReclaimWorktree', () => {
  it('offers removal only for clean, pushed and idle checkouts', () => {
    expect(classifySpaceReclaimWorktree(input({}))).toEqual({
      group: 'idle-worktree',
      reason: 'clean-pushed-idle',
      action: 'remove-worktree'
    })
    expect(classifySpaceReclaimWorktree(input({ managed: false }))?.action).toBe('remove-unmanaged')
  })

  it('never offers a dirty, unpushed or unreadable checkout for removal', () => {
    const risky = [
      { dirty: true, unpushedCommits: 0 },
      { dirty: false, unpushedCommits: 2 },
      { dirty: null, unpushedCommits: 0 },
      { dirty: false, unpushedCommits: null }
    ]
    for (const git of risky) {
      for (const managed of [true, false]) {
        const verdict = classifySpaceReclaimWorktree(input({ git, managed }))
        expect(verdict?.group).toBe('kept-work')
        expect(verdict?.action).toBeNull()
      }
    }
    expect(
      classifySpaceReclaimWorktree(input({ git: { dirty: true, unpushedCommits: 3 } }))?.reason
    ).toBe('uncommitted')
    expect(
      classifySpaceReclaimWorktree(input({ git: { dirty: false, unpushedCommits: 1 } }))?.reason
    ).toBe('unpushed')
  })

  it('leaves Orca worktrees used within the idle window and main checkouts unlisted', () => {
    expect(classifySpaceReclaimWorktree(input({ lastActivityAt: NOW - 6 * DAY }))).toBeNull()
    expect(classifySpaceReclaimWorktree(input({ isMainWorktree: true }))).toBeNull()
    expect(
      classifySpaceReclaimWorktree(input({ idleDays: 1, lastActivityAt: NOW - DAY }))?.action
    ).toBe('remove-worktree')
  })
})

describe('isLowDisk', () => {
  it('warns under 10 GiB free or under 10 % of the volume', () => {
    expect(isLowDisk(10 * 1024 - 1, null)).toBe(true)
    expect(isLowDisk(10 * 1024, null)).toBe(false)
    // The incident: 0.8 GB free of 435 GB.
    expect(isLowDisk(800, 435 * 1024)).toBe(true)
    expect(isLowDisk(40 * 1024, 435 * 1024)).toBe(true)
    expect(isLowDisk(50 * 1024, 435 * 1024)).toBe(false)
    expect(isLowDisk(null, 435 * 1024)).toBe(false)
  })
})

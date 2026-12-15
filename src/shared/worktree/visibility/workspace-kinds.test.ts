import { describe, expect, it } from 'vitest'
import { isDefaultBranchWorkspace } from './workspace-kinds'

describe('isDefaultBranchWorkspace', () => {
  it('counts a detached-HEAD main checkout but not a blank offline main', () => {
    const gitRepo = { kind: 'git' } as const
    const head = '0123456789abcdef0123456789abcdef01234567'
    expect(isDefaultBranchWorkspace({ isMainWorktree: true, branch: '', head }, gitRepo)).toBe(true)
    expect(isDefaultBranchWorkspace({ isMainWorktree: true, branch: '', head: '' }, gitRepo)).toBe(
      false
    )
  })
})

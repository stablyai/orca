import { describe, expect, it } from 'vitest'
import { getWorktreeGitIdentityDisplay } from './git-identity-display'

const head = 'abcdef1234567890'

describe('getWorktreeGitIdentityDisplay', () => {
  it('shows a non-branch symbolic HEAD as detached', () => {
    expect(getWorktreeGitIdentityDisplay({ branch: 'refs/custom/head', head })).toEqual({
      kind: 'detached',
      shortHead: 'abcdef1',
      sidebarLabel: 'Detached HEAD @ abcdef1',
      sourceControlLabel: 'Detached HEAD · abcdef1',
      tooltip: 'Detached HEAD at abcdef1. You are viewing a commit, not a branch.'
    })
  })

  it('keeps a local branch whose short name looks like a ref', () => {
    expect(getWorktreeGitIdentityDisplay({ branch: 'refs/heads/refs/custom/head', head })).toEqual({
      kind: 'branch',
      branchName: 'refs/custom/head'
    })
  })

  it('keeps a local branch and an already-short name', () => {
    expect(getWorktreeGitIdentityDisplay({ branch: 'refs/heads/main', head })).toEqual({
      kind: 'branch',
      branchName: 'main'
    })
    expect(getWorktreeGitIdentityDisplay({ branch: 'feature', head })).toEqual({
      kind: 'branch',
      branchName: 'feature'
    })
  })
})

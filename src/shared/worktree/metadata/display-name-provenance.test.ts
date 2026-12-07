import { describe, expect, it } from 'vitest'
import { automaticWorktreeDisplayName } from './display-name-provenance'

describe('automaticWorktreeDisplayName', () => {
  it('names a checkout on a non-branch ref like a detached HEAD', () => {
    expect(
      automaticWorktreeDisplayName({
        branch: 'refs/custom/head',
        projectName: 'Repo',
        path: '/tmp/custom-ref-worktree'
      })
    ).toBe('Repo')
  })

  it('uses the folder name when a non-branch ref has no project name', () => {
    expect(
      automaticWorktreeDisplayName({
        branch: 'refs/custom/head',
        projectName: undefined,
        path: '/tmp/custom-ref-worktree'
      })
    ).toBe('custom-ref-worktree')
  })

  it('keeps a local branch whose short name looks like a ref', () => {
    expect(
      automaticWorktreeDisplayName({
        branch: 'refs/heads/refs/custom/head',
        projectName: 'Repo',
        path: '/tmp/custom-ref-worktree'
      })
    ).toBe('refs/custom/head')
  })

  it('keeps a local branch short name and an already-short name', () => {
    expect(
      automaticWorktreeDisplayName({
        branch: 'refs/heads/main',
        projectName: 'Repo',
        path: '/tmp/custom-ref-worktree'
      })
    ).toBe('main')
    expect(
      automaticWorktreeDisplayName({
        branch: 'feature',
        projectName: 'Repo',
        path: '/tmp/custom-ref-worktree'
      })
    ).toBe('feature')
  })

  it('uses the project name for a detached HEAD', () => {
    expect(
      automaticWorktreeDisplayName({
        branch: '',
        projectName: 'Repo',
        path: '/tmp/custom-ref-worktree'
      })
    ).toBe('Repo')
  })
})

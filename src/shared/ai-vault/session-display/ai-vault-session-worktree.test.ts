import { describe, expect, it } from 'vitest'

import { aiVaultSessionAt } from './ai-vault-session-test-fixture'
import { composeWorktreeId } from '../../worktree/id'
import {
  canJumpToAiVaultSessionWorktree,
  createAiVaultSessionWorktreeResolver,
  resolveAiVaultSessionWorktreeDisplay
} from './ai-vault-session-worktree'

it.each([
  { path: '/work/real/', cwdAliases: [] },
  { path: '/work/link', cwdAliases: ['/work/link/src'] },
  { path: '/work/longer-link', cwdAliases: ['/work/longer-link/src'] }
])(
  'keeps the jump target at $path without treating a shared root as proof of ownership',
  ({ path, cwdAliases }) => {
    const session = { ...aiVaultSessionAt('/work/real/src'), cwdAliases }
    const resolve = createAiVaultSessionWorktreeResolver({
      repos: [],
      worktrees: [
        { id: 'folder:a', path, repoId: 'a', displayName: 'A' },
        { id: 'folder:b', path: '/work/real', repoId: 'b', displayName: 'B' }
      ]
    })

    const live = resolve(session, 'folder:b')
    expect(live?.worktreeId).toBe('folder:b')
    expect(live?.ambiguousOwner).toBeUndefined()
    const closed = resolve(session)
    expect(closed).toMatchObject({ worktreeId: 'folder:a', ambiguousOwner: true })
    expect(canJumpToAiVaultSessionWorktree(closed)).toBe(true)
  }
)

it('prefers the nested root over a longer alias of its parent', () => {
  const session = { ...aiVaultSessionAt('/work/real/src'), cwdAliases: ['/work/longer-link/src'] }
  const resolve = createAiVaultSessionWorktreeResolver({
    repos: [],
    worktrees: [
      { id: 'folder:a', path: '/work/longer-link', repoId: 'a', displayName: 'A' },
      { id: 'folder:b', path: '/work/real/src', repoId: 'b', displayName: 'B' }
    ]
  })

  const nested = resolve(session)
  expect(nested?.worktreeId).toBe('folder:b')
  expect(nested?.ambiguousOwner).toBeUndefined()
})

describe('resolveAiVaultSessionWorktreeDisplay task folder root', () => {
  it('resolves a session started at the task folder root to its workspace', () => {
    const worktreeId = composeWorktreeId('repo-1', '/work/task/repo')
    const info = resolveAiVaultSessionWorktreeDisplay({
      session: aiVaultSessionAt('/work/task'),
      worktrees: [
        {
          id: worktreeId,
          path: '/work/task/repo',
          repoId: 'repo-1',
          displayName: 'task',
          taskFolderRoot: '/work/task'
        }
      ],
      activeWorktreeId: null
    })
    expect(info).toMatchObject({ status: 'active', worktreeId })
    expect(canJumpToAiVaultSessionWorktree(info)).toBe(true)
  })
})

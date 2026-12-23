import { describe, expect, it } from 'vitest'

import { aiVaultSessionAt } from './ai-vault-session-test-fixture'
import { composeWorktreeId } from '../../worktree/id'
import {
  canJumpToAiVaultSessionWorktree,
  createAiVaultSessionWorktreeResolver,
  resolveAiVaultSessionWorktreeDisplay
} from './ai-vault-session-worktree'

it('keeps a shared root navigable without attributing the session to the first folder', () => {
  const session = aiVaultSessionAt('/work/shared/src')
  const resolve = createAiVaultSessionWorktreeResolver({
    repos: [],
    worktrees: [
      { id: 'folder:a', path: '/work/shared', repoId: 'a', displayName: 'A' },
      { id: 'folder:b', path: '/work/shared/', repoId: 'b', displayName: 'B' }
    ]
  })

  const live = resolve(session, 'folder:b')
  expect(live?.worktreeId).toBe('folder:b')
  expect(live?.ambiguousOwner).toBeUndefined()
  const closed = resolve(session)
  expect(closed).toMatchObject({ worktreeId: 'folder:a', ambiguousOwner: true })
  expect(canJumpToAiVaultSessionWorktree(closed)).toBe(true)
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

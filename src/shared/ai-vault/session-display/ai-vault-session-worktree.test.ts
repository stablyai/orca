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
  { path: '/work/link', cwdAliases: ['/work/link/src'] }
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
    expect(live).toMatchObject({ worktreeId: 'folder:b', ambiguousOwner: true })
    expect(canJumpToAiVaultSessionWorktree(live)).toBe(true)
    const closed = resolve(session)
    expect(closed).toMatchObject({ worktreeId: 'folder:a', ambiguousOwner: true })
    expect(canJumpToAiVaultSessionWorktree(closed)).toBe(true)
  }
)

it.each([
  { path: '/home/u/app', priorWorktreeIds: [] },
  {
    path: '/work/moved',
    priorWorktreeIds: [composeWorktreeId('a', '/home/u/app')]
  }
])(
  'keeps the longer root for $path without attributing a conflicting pane to it',
  ({ path, priorWorktreeIds }) => {
    const session = { ...aiVaultSessionAt('/home/u/app/src'), cwdAliases: ['/m/app/src'] }
    const resolve = createAiVaultSessionWorktreeResolver({
      repos: [],
      worktrees: [
        { id: 'folder:b', path: '/m/app', repoId: 'b', displayName: 'B' },
        { id: 'folder:a', path, priorWorktreeIds, repoId: 'a', displayName: 'A' }
      ]
    })

    const closed = resolve(session)
    expect(closed).toMatchObject({ worktreeId: 'folder:a', path: '/home/u/app' })
    expect(closed?.ambiguousOwner).toBe(true)
    expect(resolve(session, 'folder:a')?.ambiguousOwner).toBe(true)
    expect(resolve(session, 'folder:b')).toMatchObject({
      worktreeId: 'folder:a',
      ambiguousOwner: true
    })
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

it('requires matching distro evidence before attributing a Linux home to a WSL workspace', () => {
  const resolve = createAiVaultSessionWorktreeResolver({
    repos: [],
    worktrees: [{ id: 'folder:a', path: '//wsl$/Ubuntu/home/u/app', repoId: 'a', displayName: 'A' }]
  })
  const session = aiVaultSessionAt('/home/u/app/src')
  const foreign = resolve({ ...session, filePath: '//wsl$/Debian/home/u/log.jsonl' })
  expect(foreign).toMatchObject({ worktreeId: 'folder:a', ambiguousOwner: true })
  const local = resolve({ ...session, filePath: '//wsl.localhost/Ubuntu/home/u/log.jsonl' })
  expect(local?.worktreeId).toBe('folder:a')
  expect(local?.ambiguousOwner).toBeUndefined()
})

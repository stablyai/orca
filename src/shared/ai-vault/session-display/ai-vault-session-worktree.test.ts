import { describe, expect, it } from 'vitest'

import { aiVaultSessionAt } from './ai-vault-session-test-fixture'
import { composeWorktreeId } from '../../worktree/id'
import {
  canJumpToAiVaultSessionWorktree,
  resolveAiVaultSessionWorktreeDisplay,
  type AiVaultSessionOwnerWorkspace
} from './ai-vault-session-worktree'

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

describe('resolveAiVaultSessionWorktreeDisplay equal-path ties', () => {
  const first: AiVaultSessionOwnerWorkspace = {
    id: composeWorktreeId('repo-1', '/work/repo'),
    path: '/work/repo',
    repoId: 'repo-1',
    displayName: 'first'
  }
  const second: AiVaultSessionOwnerWorkspace = {
    id: composeWorktreeId('repo-1', '/work/repo::workspace:second'),
    path: '/work/repo',
    repoId: 'repo-1',
    displayName: 'second'
  }
  const elsewhere: AiVaultSessionOwnerWorkspace = {
    id: composeWorktreeId('repo-1', '/work/other'),
    path: '/work/other',
    repoId: 'repo-1',
    displayName: 'other'
  }
  const worktrees = [first, second, elsewhere]

  it('keeps the first-listed workspace when no workspace is active', () => {
    const info = resolveAiVaultSessionWorktreeDisplay({
      session: aiVaultSessionAt('/work/repo'),
      worktrees,
      activeWorktreeId: null
    })
    expect(info).toMatchObject({ worktreeId: first.id })
  })

  it('prefers the active workspace when it ties for the same path', () => {
    const info = resolveAiVaultSessionWorktreeDisplay({
      session: aiVaultSessionAt('/work/repo'),
      worktrees,
      activeWorktreeId: second.id
    })
    expect(info).toMatchObject({ status: 'current', worktreeId: second.id, label: 'second' })
  })

  it('ignores an active workspace on a different path', () => {
    const info = resolveAiVaultSessionWorktreeDisplay({
      session: aiVaultSessionAt('/work/repo'),
      worktrees,
      activeWorktreeId: elsewhere.id
    })
    expect(info).toMatchObject({ worktreeId: first.id })
  })

  it('never overrides a recorded structured-session owner', () => {
    const session = {
      ...aiVaultSessionAt('/work/repo'),
      structuredSession: { sessionId: 's-1', workspaceId: first.id }
    }
    const info = resolveAiVaultSessionWorktreeDisplay({
      session,
      worktrees,
      activeWorktreeId: second.id
    })
    expect(info).toMatchObject({ worktreeId: first.id })
  })

  it('skips the tie-break entirely when a recorded owner exists, even an archived one', () => {
    const session = {
      ...aiVaultSessionAt('/work/repo'),
      structuredSession: { sessionId: 's-1', workspaceId: 'archived-workspace-c' }
    }
    const info = resolveAiVaultSessionWorktreeDisplay({
      session,
      worktrees,
      activeWorktreeId: second.id
    })
    expect(info).toMatchObject({ worktreeId: first.id })
  })

  it('keeps the original owner when the active id is ambiguous across hosts', () => {
    const localSecond: AiVaultSessionOwnerWorkspace = { ...second }
    const remoteSecond: AiVaultSessionOwnerWorkspace = { ...second, hostId: 'ssh:remote-box' }
    const info = resolveAiVaultSessionWorktreeDisplay({
      session: aiVaultSessionAt('/work/repo'),
      worktrees: [first, localSecond, remoteSecond],
      activeWorktreeId: second.id
    })
    expect(info).toMatchObject({ worktreeId: first.id })
  })

  it('ignores an active workspace on a different host despite the equal path', () => {
    const remoteOwner: AiVaultSessionOwnerWorkspace = {
      id: composeWorktreeId('repo-1', '/work/repo::workspace:remote'),
      path: '/work/repo',
      repoId: 'repo-1',
      displayName: 'remote',
      hostId: 'ssh:remote-box'
    }
    const session = {
      ...aiVaultSessionAt('/work/repo'),
      executionHostId: 'ssh:remote-box' as const
    }
    const info = resolveAiVaultSessionWorktreeDisplay({
      session,
      worktrees: [remoteOwner, first],
      activeWorktreeId: first.id
    })
    expect(info).toMatchObject({ worktreeId: remoteOwner.id })
  })

  it('prefers the active workspace on the same remote host', () => {
    const remoteFirst: AiVaultSessionOwnerWorkspace = {
      ...first,
      hostId: 'ssh:remote-box'
    }
    const remoteSecond: AiVaultSessionOwnerWorkspace = {
      ...second,
      hostId: 'ssh:remote-box'
    }
    const session = {
      ...aiVaultSessionAt('/work/repo'),
      executionHostId: 'ssh:remote-box' as const
    }
    const info = resolveAiVaultSessionWorktreeDisplay({
      session,
      worktrees: [remoteFirst, remoteSecond],
      activeWorktreeId: remoteSecond.id
    })
    expect(info).toMatchObject({ status: 'current', worktreeId: remoteSecond.id })
  })
})

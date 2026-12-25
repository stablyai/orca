import { describe, expect, it } from 'vitest'

import { aiVaultSessionAt } from './ai-vault-session-test-fixture'
import { composeWorktreeId } from '../../worktree/id'
import {
  aiVaultSessionResumeWorktreeIds,
  canJumpToAiVaultSessionWorktree,
  resolveAiVaultSessionWorktreeDisplay,
  resolveAiVaultSessionWorktreeInfo
} from './ai-vault-session-worktree'
import type { AiVaultSessionOwnerWorkspace } from './ai-vault-session-worktree-candidates'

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

describe('sessions started outside Orca in a folder several workspaces share', () => {
  const folder = (id: string): AiVaultSessionOwnerWorkspace => ({
    id: `folder:${id}`,
    path: '/work/project',
    repoId: `folder-workspace:${id}`,
    displayName: id
  })
  const resolve = (worktrees: AiVaultSessionOwnerWorkspace[], paneOwnerWorkspaceId?: string) =>
    resolveAiVaultSessionWorktreeInfo({
      session: aiVaultSessionAt('/work/project/sub'),
      worktrees,
      activeWorktreeId: 'folder:b',
      paneOwnerWorkspaceId
    })

  it('names no workspace, and resumes in the active one first', () => {
    const info = resolve([folder('a'), folder('b')])
    expect(info).toEqual({
      status: 'active',
      label: 'work/project',
      path: '/work/project',
      tiedWorktreeIds: ['folder:b', 'folder:a']
    })
    expect(canJumpToAiVaultSessionWorktree(info)).toBe(false)
    expect(aiVaultSessionResumeWorktreeIds(info)).toEqual(['folder:b', 'folder:a'])
  })

  it('still names the workspace when a pane, a Git worktree or archiving settles it', () => {
    const git = { ...folder('git'), id: composeWorktreeId('repo-1', '/work/project') }
    expect(resolve([folder('a'), folder('b')], 'folder:a')?.worktreeId).toBe('folder:a')
    expect(resolve([git, folder('a'), folder('b')])?.worktreeId).toBe(git.id)
    expect(resolve([folder('a'), { ...folder('b'), isArchived: true }])?.worktreeId).toBe(
      'folder:a'
    )
  })
})

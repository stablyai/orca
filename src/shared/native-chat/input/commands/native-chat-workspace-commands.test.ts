import { describe, expect, it } from 'vitest'
import { matchWorkspaceCommandTrigger } from './native-chat-workspace-commands'
import {
  rankWorkspacePickerRepos,
  rankWorkspacePickerWorktrees,
  type WorkspacePickerRepoItem,
  type WorkspacePickerWorktreeItem
} from '../../../bots/bot-workspace-picker-search'
import { repoMentionToken } from '../../../bots/bot-workspace-mention-context'

describe('native-chat-workspace-commands & ranking', () => {
  it('matches /repo and /worktree with spaces and slashes in the filter query', () => {
    expect(matchWorkspaceCommandTrigger('/worktree feat/auth-refactor')).toEqual({
      command: 'worktree',
      query: 'feat/auth-refactor',
      from: 0,
      triggerKey: 'workspace:worktree:0'
    })
    expect(matchWorkspaceCommandTrigger('fix tests in /repo my app')).toEqual({
      command: 'repo',
      query: 'my app',
      from: 13,
      triggerKey: 'workspace:repo:13'
    })
  })

  it('picks the last workspace command on the line and ignores /repository or embedded pills', () => {
    expect(matchWorkspaceCommandTrigger('/repository foo')).toBeNull()
    expect(matchWorkspaceCommandTrigger('/repo old /worktree feat/x')).toEqual({
      command: 'worktree',
      query: 'feat/x',
      from: 10,
      triggerKey: 'workspace:worktree:10'
    })
    const withPill = `/repo ${repoMentionToken({ id: 'r1', displayName: 'App' })} `
    expect(matchWorkspaceCommandTrigger(withPill)).toBeNull()
  })

  it('ranks bound project and recently used repos first, then fuzzy-matches paths', () => {
    const repos: WorkspacePickerRepoItem[] = [
      { id: 'r1', displayName: 'zebra', path: '/code/zebra', kind: 'git', hostId: 'local' },
      {
        id: 'r2',
        displayName: 'alpha',
        path: '/code/alpha',
        kind: 'git',
        hostId: 'local',
        recentOrder: 0
      },
      {
        id: 'r3',
        displayName: 'bound-app',
        path: '/code/bound-app',
        kind: 'git',
        hostId: 'local',
        isBoundProject: true
      }
    ]
    expect(rankWorkspacePickerRepos(repos, '').map((r) => r.id)).toEqual(['r3', 'r2', 'r1'])
    expect(rankWorkspacePickerRepos(repos, 'zbr').map((r) => r.id)).toEqual(['r1'])
  })

  it('scopes /worktree to the selected repo unless showAllRepos is enabled', () => {
    const worktrees: WorkspacePickerWorktreeItem[] = [
      {
        id: 'r1::/a',
        repoId: 'r1',
        repoName: 'App',
        displayName: 'auth',
        branch: 'feat/auth',
        path: '/a',
        hostId: 'local'
      },
      {
        id: 'r2::/b',
        repoId: 'r2',
        repoName: 'Api',
        displayName: 'auth',
        branch: 'feat/auth',
        path: '/b',
        hostId: 'local'
      }
    ]
    expect(
      rankWorkspacePickerWorktrees(worktrees, 'auth', { scopedRepoId: 'r1' }).map((w) => w.id)
    ).toEqual(['r1::/a'])
    expect(
      rankWorkspacePickerWorktrees(worktrees, 'auth', {
        scopedRepoId: 'r1',
        showAllRepos: true
      }).map((w) => w.id)
    ).toEqual(['r1::/a', 'r2::/b'])
  })
})

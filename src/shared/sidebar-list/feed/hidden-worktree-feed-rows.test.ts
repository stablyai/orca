// A hidden workspace's stamp rides main's feed row back to the window's sidebar list.
import { describe, expect, it } from 'vitest'
import type { Repo } from '../../repository/repo-types'
import type { Worktree } from '../../worktree/types'
import { buildWorkspaceRows, WorkspaceRowsSnapshotSchema } from '../feed-facts/workspace-rows'
import { readFeedWorkspaceRow } from './sidebar-feed-worktrees'

const repo: Repo = {
  id: 'repo',
  path: '/work/app',
  displayName: 'app',
  badgeColor: '#000',
  addedAt: 0,
  executionHostId: 'local'
}

function worktree(id: string, extra: Partial<Worktree> = {}): Worktree {
  return {
    id: `repo::/work/${id}`,
    repoId: 'repo',
    path: `/work/${id}`,
    head: 'abc',
    branch: `refs/heads/${id}`,
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    linkedGitLabMR: null,
    linkedGitLabIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...extra
  }
}

function feedRows(worktrees: Worktree[]): Map<string, Worktree | null> {
  const rows = buildWorkspaceRows({
    worktrees,
    folderWorkspaces: [],
    repos: [repo],
    lineageById: {}
  })
  // The window reads the snapshot main sent, so it goes through the wire schema first.
  const sent = WorkspaceRowsSnapshotSchema.parse({
    revision: 1,
    rows: Object.fromEntries(rows)
  })
  return new Map(
    Object.entries(sent.rows).map(([identity, row]) => [
      row.id,
      readFeedWorkspaceRow(identity, row)?.worktree ?? null
    ])
  )
}

describe('hidden workspaces in the sidebar feed', () => {
  it('carries the stamp of a hidden workspace and none for a listed one', () => {
    const rows = feedRows([worktree('hidden', { hiddenAt: 1700 }), worktree('listed')])
    expect(rows.get('repo::/work/hidden')?.hiddenAt).toBe(1700)
    expect(rows.get('repo::/work/listed')).not.toHaveProperty('hiddenAt')
  })

  it('treats a cleared stamp as listed', () => {
    const rows = feedRows([worktree('shown', { hiddenAt: null })])
    expect(rows.get('repo::/work/shown')).not.toHaveProperty('hiddenAt')
  })
})

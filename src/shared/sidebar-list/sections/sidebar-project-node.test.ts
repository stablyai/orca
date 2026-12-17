import { describe, expect, it } from 'vitest'
import type { Repo } from '../../repository/repo-types'
import type { Worktree } from '../../worktree/types'
import {
  buildSidebarProjectNode,
  getProjectNodeHostRepos,
  getProjectNodeHostWorktreeScope,
  isMultiHostProjectNode
} from './sidebar-project-node'
import type { WorktreeGroupEntry } from './worktree-group-entry'

const repo = (id: string, extra: Partial<Repo> = {}): Repo => ({
  id,
  path: `/r/${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
  ...extra
})

const worktree = (id: string, repoId: string, hostId: Worktree['hostId']): Worktree => ({
  id,
  repoId,
  hostId,
  path: `/w/${id}`,
  branch: `refs/heads/${id}`,
  head: 'h',
  isBare: false,
  isMainWorktree: false,
  displayName: id,
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
})

describe('buildSidebarProjectNode', () => {
  const local = repo('p')
  const remote = repo('p', { connectionId: 'box' })
  const worktrees = [worktree('p-local', 'p', 'local'), worktree('p-remote', 'p', 'ssh:box')]
  const group: WorktreeGroupEntry = {
    label: 'p',
    items: worktrees,
    repo: local,
    repoIds: new Set(['p'])
  }

  it('keeps one logical project with a placement per host registration', () => {
    const node = buildSidebarProjectNode({
      projectKey: 'project:p',
      label: 'p',
      group,
      repoMap: new Map([['p', local]]),
      repoOf: (worktree) => (worktree.hostId === 'ssh:box' ? remote : local),
      noticeRepoOf: () => [],
      hasPendingCreation: () => false,
      defaultHostId: 'local'
    })
    expect(isMultiHostProjectNode(node)).toBe(true)
    expect([...node.hostPlacements.keys()]).toEqual(['local', 'ssh:box'])
    expect(node.hostPlacements.get('local')?.repo).toBe(local)
    expect(node.hostPlacements.get('ssh:box')?.repo).toBe(remote)
    expect(getProjectNodeHostRepos(node)).toEqual(
      new Map([
        ['local', local],
        ['ssh:box', remote]
      ])
    )
    expect(getProjectNodeHostWorktreeScope(node)).toEqual({
      hostWorktreeCounts: new Map([
        ['local', 1],
        ['ssh:box', 1]
      ]),
      hostWorktreeIds: new Map([
        ['local', ['p-local']],
        ['ssh:box', ['p-remote']]
      ])
    })
  })

  it('omits per-host header metadata when all rows sit on the header host', () => {
    const node = buildSidebarProjectNode({
      projectKey: 'project:p',
      label: 'p',
      group: {
        label: 'p',
        items: [worktree('p1', 'p', 'local')],
        repo: local,
        repoIds: new Set(['p'])
      },
      repoMap: new Map([['p', local]]),
      repoOf: () => local,
      noticeRepoOf: () => [],
      hasPendingCreation: () => false,
      defaultHostId: 'local'
    })
    expect(isMultiHostProjectNode(node)).toBe(false)
    expect(getProjectNodeHostRepos(node)).toBeUndefined()
  })

  it('keeps pending and notice work on the host that owns it', () => {
    const node = buildSidebarProjectNode({
      projectKey: 'project:p',
      label: 'p',
      group: { label: 'p', items: [], repo: local, repoIds: new Set(['p']) },
      repoMap: new Map([['p', local]]),
      repoOf: () => local,
      noticeRepoOf: () => [remote],
      hasPendingCreation: () => true,
      defaultHostId: 'local'
    })
    expect(node.hostPlacements.get('ssh:box')?.noticeRepoIds).toEqual(['p'])
    expect(node.hostPlacements.get('local')?.pendingCreationRepoIds).toEqual(['p'])
  })
})

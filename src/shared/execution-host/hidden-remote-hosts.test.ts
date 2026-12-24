import { describe, expect, it } from 'vitest'
import {
  expandHiddenToggleHostIds,
  getHiddenExecutionHostIdSet,
  isExecutionHostHidden,
  normalizeHiddenExecutionHostIds,
  toggleHiddenExecutionHostIds
} from './hidden-remote-hosts'
import {
  filterFolderWorkspacesForVisibleHosts,
  filterProjectGroupsForVisibleHosts,
  filterReposForVisibleHosts
} from '../sidebar-list/hosts/host-filtering'
import { filterBotSidebarEntriesByHost } from '../bots/bot-sidebar-host-filter'
import { feedPendingCreations } from '../sidebar-list/feed/feed-pending-creations'
import { mergeDraggedHostSectionOrder } from '../sidebar-list/hosts/host-section-order'
import { selectVisibleSidebarWorktrees } from '../sidebar-list/selection/visible-worktrees'
import {
  filterWorkspaceRows,
  NO_WORKSPACE_ROW_FILTERS
} from '../workspace-view/workspace-row-filters'
import type { ExecutionHostId } from './execution-host'
import type { Repo } from '../repository/repo-types'
import type { FolderWorkspace } from '../folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../project/groups/project-group-types'

const managedEnvironments = [
  {
    id: 'env-prod',
    orcadDeployment: { kind: 'ssh' as const, sshTargetId: 'prod-box' }
  },
  {
    id: 'env-standalone'
  }
]

function makeRepo(id: string, overrides: Partial<Repo>): Repo {
  return {
    id,
    path: `/repos/${id}`,
    displayName: id,
    badgeColor: '#000',
    addedAt: 1,
    ...overrides
  }
}

function makeProjectGroup(id: string, executionHostId: ExecutionHostId): ProjectGroup {
  return {
    id,
    name: id,
    parentPath: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1,
    executionHostId
  }
}

function makeFolderWorkspace(
  id: string,
  projectGroupId: string,
  executionHostId: ExecutionHostId
): FolderWorkspace {
  return {
    id,
    projectGroupId,
    name: id,
    folderPath: `/folders/${id}`,
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1,
    executionHostId
  }
}

describe('hidden-remote-hosts', () => {
  it('normalizes canonical remote host IDs and rejects local, plumbing, and malformed values', () => {
    expect(
      normalizeHiddenExecutionHostIds([
        'local',
        'runtime:wsl:Ubuntu',
        'runtime:wsl%3AUbuntu',
        'ssh:prod-box',
        'ssh:runtime-ssh-ephemeral',
        'ssh:machine-owned',
        'runtime:unresolved-owner',
        '',
        42,
        null
      ])
    ).toEqual(['runtime:wsl%3AUbuntu', 'ssh:prod-box'])
  })

  it('expands hidden hosts across managed SSH/runtime pairs and relayed WSL children', () => {
    const hidden = getHiddenExecutionHostIdSet(
      { hiddenExecutionHostIds: ['runtime:env-prod'] },
      {
        runtimeEnvironments: managedEnvironments,
        relayedWslHosts: [
          { environmentId: 'relayed-wsl-ubuntu', pairedEnvironmentId: 'env-prod' },
          { environmentId: 'relayed-wsl-other', pairedEnvironmentId: 'env-standalone' }
        ]
      }
    )
    expect(isExecutionHostHidden('runtime:env-prod', hidden)).toBe(true)
    expect(isExecutionHostHidden('ssh:prod-box', hidden)).toBe(true)
    expect(isExecutionHostHidden('runtime:relayed-wsl-ubuntu', hidden)).toBe(true)
    expect(isExecutionHostHidden('runtime:relayed-wsl-other', hidden)).toBe(false)
    expect(isExecutionHostHidden('local', hidden)).toBe(false)
  })

  it('toggles a managed server and its SSH target together when hiding and re-enabling', () => {
    expect(expandHiddenToggleHostIds('runtime:env-prod', managedEnvironments)).toEqual([
      'runtime:env-prod',
      'ssh:prod-box'
    ])

    const afterHide = toggleHiddenExecutionHostIds(
      [],
      'runtime:env-prod',
      true,
      managedEnvironments
    )
    expect(afterHide).toEqual(['runtime:env-prod', 'ssh:prod-box'])

    const afterUnhide = toggleHiddenExecutionHostIds(
      afterHide,
      'ssh:prod-box',
      false,
      managedEnvironments
    )
    expect(afterUnhide).toEqual([])
  })

  it('transitively expands multiple managed environments sharing an SSH target regardless of array order', () => {
    const sharedSshEnvironments = [
      { id: 'env-first', orcadDeployment: { kind: 'ssh' as const, sshTargetId: 'shared-box' } },
      { id: 'env-second', orcadDeployment: { kind: 'ssh' as const, sshTargetId: 'shared-box' } }
    ]

    expect(expandHiddenToggleHostIds('runtime:env-second', sharedSshEnvironments)).toEqual([
      'runtime:env-second',
      'ssh:shared-box',
      'runtime:env-first'
    ])

    const hidden = getHiddenExecutionHostIdSet(
      { hiddenExecutionHostIds: ['runtime:env-second'] },
      { runtimeEnvironments: sharedSshEnvironments }
    )
    expect(isExecutionHostHidden('runtime:env-first', hidden)).toBe(true)
    expect(isExecutionHostHidden('ssh:shared-box', hidden)).toBe(true)
    expect(isExecutionHostHidden('runtime:env-second', hidden)).toBe(true)
  })

  it('filters repos, project groups, folders, worktrees, and bots belonging to hidden hosts', () => {
    const hidden = getHiddenExecutionHostIdSet(
      { hiddenExecutionHostIds: ['runtime:env-prod'] },
      { runtimeEnvironments: managedEnvironments }
    )

    const repos: Repo[] = [
      makeRepo('r-local', { executionHostId: 'local' }),
      makeRepo('r-runtime', { executionHostId: 'runtime:env-prod' }),
      makeRepo('r-ssh', { connectionId: 'prod-box' }),
      makeRepo('r-other', { executionHostId: 'runtime:env-standalone' })
    ]
    expect(filterReposForVisibleHosts(repos, null, 'local', hidden).map((repo) => repo.id)).toEqual(
      ['r-local', 'r-other']
    )

    const groups: ProjectGroup[] = [
      makeProjectGroup('g-local', 'local'),
      makeProjectGroup('g-hidden', 'runtime:env-prod')
    ]
    expect(
      filterProjectGroupsForVisibleHosts(groups, null, 'local', hidden).map((group) => group.id)
    ).toEqual(['g-local'])

    const folders: FolderWorkspace[] = [
      makeFolderWorkspace('f-local', 'g-local', 'local'),
      makeFolderWorkspace('f-hidden', 'g-hidden', 'runtime:env-prod')
    ]
    expect(
      filterFolderWorkspacesForVisibleHosts(folders, groups, null, 'local', hidden).map(
        (folder) => folder.id
      )
    ).toEqual(['f-local'])

    const rows: { id: string; hostId: ExecutionHostId }[] = [
      { id: 'wt-local', hostId: 'local' },
      { id: 'wt-hidden', hostId: 'runtime:env-prod' },
      { id: 'wt-ssh-hidden', hostId: 'ssh:prod-box' },
      { id: 'wt-other', hostId: 'runtime:env-standalone' }
    ]
    const filteredRows = filterWorkspaceRows(rows, NO_WORKSPACE_ROW_FILTERS, {
      isArchived: () => false,
      isInHiddenProject: () => false,
      isProjectHidden: () => false,
      hiddenHostIds: hidden,
      isFolderWorkspace: () => false,
      repoId: () => 'repo',
      hostId: (row) => row.hostId,
      isOtherClient: () => false,
      isDefaultBranch: () => false,
      isAutomationCreated: () => false,
      isCliCreated: () => false,
      isDetachedHead: () => false,
      isMainWorktree: () => false,
      isSleeping: () => false
    })
    expect(filteredRows.map((row) => row.id)).toEqual(['wt-local', 'wt-other'])

    const botEntries = [
      { kind: 'bot' as const, bot: { id: 'b-local', hostId: 'local' as const } },
      { kind: 'bot' as const, bot: { id: 'b-hidden', hostId: 'runtime:env-prod' as const } },
      {
        kind: 'group' as const,
        group: { id: 'bg-other', hostId: 'runtime:env-standalone' as const }
      }
    ]
    const visibleBots = filterBotSidebarEntriesByHost(botEntries, null, undefined, hidden)
    expect(visibleBots).toHaveLength(2)
    expect(
      visibleBots.map((entry) => (entry.kind === 'bot' ? entry.bot.id : entry.group.id))
    ).toEqual(['b-local', 'bg-other'])
  })

  it('filters pending creations and forced-visible targets on hidden hosts while preserving hidden host reorder slots', () => {
    const hidden = getHiddenExecutionHostIdSet({ hiddenExecutionHostIds: ['runtime:env-prod'] })
    const repoMap = new Map<string, Repo>([
      ['r-local', makeRepo('r-local', { executionHostId: 'local' })],
      ['r-hidden', makeRepo('r-hidden', { executionHostId: 'runtime:env-prod' })]
    ])
    const pending = feedPendingCreations(
      {
        creations: new Map([
          ['c-local', { creationId: 'c-local', repoId: 'r-local' }],
          ['c-hidden', { creationId: 'c-hidden', repoId: 'r-hidden' }]
        ])
      },
      { workspaces: [], repoMap },
      undefined,
      hidden,
      'local'
    )
    expect(pending).toEqual([{ creationId: 'c-local', repoId: 'r-local' }])

    // Hidden hosts stay in saved host section order when dragging the remaining visible sections.
    expect(
      mergeDraggedHostSectionOrder(
        ['runtime:env-standalone', 'local'],
        ['local', 'runtime:env-prod', 'runtime:env-standalone'],
        ['local', 'runtime:env-prod', 'runtime:env-standalone']
      )
    ).toEqual(['runtime:env-standalone', 'local', 'runtime:env-prod'])

    // Forced visibility must not resurrect a worktree on a hidden host.
    const hiddenWt = {
      id: 'wt-hidden',
      repoId: 'r-hidden',
      path: '/srv/wt-hidden',
      head: 'abc',
      branch: 'main',
      isBare: false,
      isMainWorktree: true,
      displayName: 'wt-hidden',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 1,
      hostId: 'runtime:env-prod' as const
    }
    const visible = selectVisibleSidebarWorktrees({
      rows: [hiddenWt],
      ancestorByIdentity: new Map([['runtime:env-prod|wt-hidden', hiddenWt]]),
      rankOf: () => 0,
      filters: NO_WORKSPACE_ROW_FILTERS,
      facts: {
        isArchived: () => false,
        isInHiddenProject: () => false,
        isProjectHidden: () => false,
        hiddenHostIds: hidden,
        isFolderWorkspace: () => false,
        repoId: (row) => row.repoId,
        hostId: (row) => row.hostId ?? 'local',
        isOtherClient: () => false,
        isDefaultBranch: () => false,
        isAutomationCreated: () => false,
        isCliCreated: () => false,
        isDetachedHead: () => false,
        isMainWorktree: () => true,
        isSleeping: () => false
      },
      worktreeLineageById: {},
      filterRepoIds: [],
      forcedVisibleWorktreeIds: ['wt-hidden']
    })
    expect(visible).toEqual([])
  })
})

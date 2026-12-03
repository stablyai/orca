// Invariant tests for project-window sidebar scoping (§3b: W1, W2, W3, W10, W12, W15, W23).
import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import type { FolderWorkspace } from '../folder-workspaces/folder-workspace-types'
import type { Repo } from '../repository/repo-types'
import { NO_WORKSPACE_ROW_FILTERS } from '../workspace-view/workspace-row-filters'
import { getWorktreeHostIdentity } from '../worktree/host-qualified-identity'
import type { WorktreeLineage } from '../worktree/lineage-types'
import type { Worktree } from '../worktree/types'
import type { SidebarLineageParentIdentities } from './lineage/worktree-lineage-projection'
import {
  filterCollapsedGroupsForProjectWindow,
  filterRowsForProjectWindow,
  resolveProjectWindowMemberIdentities,
  withoutProjectAndHostFilters,
  type ProjectWindowScope
} from './project-window-scope'
import type { Row } from './row-types'
import { selectVisibleSidebarWorktrees } from './selection/visible-worktrees'
import { planSidebarRows } from './sidebar-row-plan'

const SSH_HOST = toSshExecutionHostId('ssh-box')
const SERVER_HOST = toRuntimeExecutionHostId('srv-1')

function makeRepo(id: string, displayName: string, hostId?: ExecutionHostId): Repo {
  return {
    id,
    displayName,
    path: `/repos/${id}`,
    kind: 'git',
    badgeColor: '#6b7280',
    addedAt: 1,
    ...(hostId && hostId !== LOCAL_EXECUTION_HOST_ID ? { executionHostId: hostId } : {})
  }
}

function makeWorktree(id: string, repoId: string, overrides: Partial<Worktree> = {}): Worktree {
  return {
    id,
    repoId,
    instanceId: `${id}-inst`,
    path: `/worktrees/${id}`,
    head: 'abc123',
    branch: 'refs/heads/feat',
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
    lastActivityAt: 100,
    hostId: LOCAL_EXECUTION_HOST_ID,
    ...overrides
  }
}

function makeLineage(
  worktreeId: string,
  parentWorktreeId: string,
  overrides: Partial<WorktreeLineage> = {}
): WorktreeLineage {
  return {
    worktreeId,
    worktreeInstanceId: `${worktreeId}-inst`,
    parentWorktreeId,
    parentWorktreeInstanceId: `${parentWorktreeId}-inst`,
    origin: 'orchestration',
    capture: { source: 'explicit-cli-flag', confidence: 'explicit' },
    createdAt: 1,
    ...overrides
  }
}

function makeFolderWorkspace(id: string, folderPath = `/folders/${id}`): FolderWorkspace {
  return {
    id,
    projectGroupId: 'grp-1',
    name: id,
    folderPath,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    linkedTask: null,
    isArchived: false,
    createdAt: 1,
    updatedAt: 1,
    lastActivityAt: 1,
    sortOrder: 0,
    isPinned: false,
    isUnread: false,
    comment: ''
  }
}

function buildProjectWindowRows(args: {
  repos: Repo[]
  worktrees: Worktree[]
  folderWorkspaces?: FolderWorkspace[]
  lineageById?: Record<string, WorktreeLineage>
  lineageParentIdentities?: SidebarLineageParentIdentities
  projectWindowScope: ProjectWindowScope
  filters?: Partial<typeof NO_WORKSPACE_ROW_FILTERS>
  collapsedGroups?: Set<string>
  groupBy?: 'repo' | 'none' | 'workspace-status'
}): Row[] {
  const repoMap = new Map(args.repos.map((r) => [r.id, r]))
  const repoOf = (worktree: Worktree) => repoMap.get(worktree.repoId)
  const worktreeMap = new Map(args.worktrees.map((w) => [w.id, w]))
  const lineageById = args.lineageById ?? {}
  const folderWorkspaces = args.folderWorkspaces ?? []

  const memberIdentities = resolveProjectWindowMemberIdentities({
    scope: args.projectWindowScope,
    worktrees: args.worktrees,
    folderWorkspaces,
    lineageById,
    lineageParentIdentities: args.lineageParentIdentities,
    repoOf,
    defaultHostId: LOCAL_EXECUTION_HOST_ID
  })
  const scopedWorktrees = args.worktrees.filter((w) =>
    memberIdentities.has(getWorktreeHostIdentity(w))
  )
  const effectiveFilters = withoutProjectAndHostFilters({
    ...NO_WORKSPACE_ROW_FILTERS,
    ...args.filters
  })
  const visibleWorktrees = selectVisibleSidebarWorktrees({
    rows: scopedWorktrees,
    ancestorByIdentity: new Map(
      scopedWorktrees
        .filter((w) => !w.isArchived)
        .map((w) => [getWorktreeHostIdentity(w), w] as const)
    ),
    rankOf: (w) => scopedWorktrees.indexOf(w),
    filters: effectiveFilters,
    facts: {
      isArchived: (w) => w.isArchived,
      isInHiddenProject: () => false,
      isProjectHidden: () => false,
      isFolderWorkspace: () => false,
      repoId: (w) => w.repoId,
      hostId: (w) => w.hostId ?? LOCAL_EXECUTION_HOST_ID,
      isOtherClient: () => false,
      isDefaultBranch: (w) => w.isMainWorktree,
      isAutomationCreated: (w) => Boolean(w.automationProvenance),
      isCliCreated: (w) => Boolean(w.cliProvenance),
      isDetachedHead: () => false,
      isMainWorktree: (w) => w.isMainWorktree,
      isSleeping: () => false
    },
    worktreeLineageById: lineageById,
    lineageParentIdentities: args.lineageParentIdentities,
    filterRepoIds: effectiveFilters.filterRepoIds
  })
  const plan = planSidebarRows({
    groupBy: args.groupBy ?? 'repo',
    sortBy: 'name',
    worktrees: visibleWorktrees,
    repoMap,
    prGroupOf: () => 'in-progress',
    workspaceStatuses: [],
    projectOrderBy: 'manual',
    lineageById,
    lineageParentIdentities: args.lineageParentIdentities,
    worktreeMap,
    nestLineage: true,
    projectGroups: [],
    placeholderRepoIds: new Set(),
    importedWorktreesByRepo: new Map(),
    newExternalWorktreesInboxByRepo: new Map(),
    pendingCreations: [],
    projectGrouping: { projects: [], projectHostSetups: [] },
    folderWorkspaces: [],
    defaultHostId: LOCAL_EXECUTION_HOST_ID,
    pinnedDisplayPolicy: 'single-location',
    filterRepoIds: effectiveFilters.filterRepoIds
  })
  const collapsed = filterCollapsedGroupsForProjectWindow(args.collapsedGroups ?? new Set())
  return filterRowsForProjectWindow(plan.render(collapsed), args.projectWindowScope)
}

describe('project-window sidebar scoping (§3b)', () => {
  const repoA = makeRepo('repo-a', 'Repo A')
  const repoB = makeRepo('repo-b', 'Repo B')

  it('returns empty rows while scope is pending so a booting project window never flashes other projects', () => {
    const rows = buildProjectWindowRows({
      repos: [repoA, repoB],
      worktrees: [makeWorktree('a1', 'repo-a'), makeWorktree('b1', 'repo-b')],
      projectWindowScope: { kind: 'pending' }
    })
    expect(rows).toEqual([])
  })

  it('scopes to one project, omits repo headers, ignores main repo/host filters and collapse state, and keeps row filters (W23)', () => {
    const wsNormal = makeWorktree('a-normal', 'repo-a')
    const wsDefaultBranch = makeWorktree('a-main', 'repo-a', { isMainWorktree: true })
    const wsOther = makeWorktree('b-only', 'repo-b')

    const rows = buildProjectWindowRows({
      repos: [repoA, repoB],
      worktrees: [wsNormal, wsDefaultBranch, wsOther],
      projectWindowScope: { kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-a' },
      // Main's repo & host filters exclude repo-a and local, and main collapsed repo-a;
      // the project window must ignore those while obeying hideDefaultBranchWorkspace (W23).
      filters: {
        filterRepoIds: ['repo-b'],
        visibleHostIds: [SSH_HOST],
        hideDefaultBranchWorkspace: true
      },
      collapsedGroups: new Set(['repo:repo-a', 'host:local'])
    })

    expect(rows.some((r) => r.type === 'header')).toBe(false)
    expect(rows.filter((r) => r.type === 'item').map((r) => r.worktree.id)).toEqual(['a-normal'])
  })

  it('W1/W2/W3: includes cross-project child in parent project window with project badge and excludes it from child repo window', () => {
    const parentA = makeWorktree('a-parent', 'repo-a')
    const childB = makeWorktree('b-child', 'repo-b')
    const standaloneB = makeWorktree('b-standalone', 'repo-b')
    const lineageById = {
      'b-child': makeLineage('b-child', 'a-parent')
    }

    const rowsInA = buildProjectWindowRows({
      repos: [repoA, repoB],
      worktrees: [parentA, childB, standaloneB],
      lineageById,
      projectWindowScope: { kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-a' }
    })
    const itemsInA = rowsInA.filter((r) => r.type === 'item')
    expect(itemsInA.map((r) => r.worktree.id)).toEqual(['a-parent', 'b-child'])
    const childRowInA = itemsInA.find((r) => r.worktree.id === 'b-child')
    expect(childRowInA?.showProjectName).toBe(true)
    expect(childRowInA?.depth).toBe(1)

    // W2 & W3: Repo B's project window must NOT show b-child because its lineage root is in repo-a.
    const rowsInB = buildProjectWindowRows({
      repos: [repoA, repoB],
      worktrees: [parentA, childB, standaloneB],
      lineageById,
      projectWindowScope: { kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-b' }
    })
    expect(rowsInB.filter((r) => r.type === 'item').map((r) => r.worktree.id)).toEqual([
      'b-standalone'
    ])
  })

  it('W10: excludes folder workspaces and worktrees nested under a folder workspace', () => {
    const folder = makeFolderWorkspace('folder-1')
    const folderWsId = `folder:${folder.id}`
    const childUnderFolder = makeWorktree('a-under-folder', 'repo-a')
    const standaloneA = makeWorktree('a-standalone', 'repo-a')
    const lineageParentIdentities: SidebarLineageParentIdentities = new Map([
      [
        getWorktreeHostIdentity(childUnderFolder),
        getWorktreeHostIdentity({ id: folderWsId, hostId: LOCAL_EXECUTION_HOST_ID })
      ]
    ])

    const rows = buildProjectWindowRows({
      repos: [repoA],
      worktrees: [childUnderFolder, standaloneA],
      folderWorkspaces: [folder],
      lineageParentIdentities,
      projectWindowScope: { kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-a' }
    })
    expect(rows.some((r) => r.type === 'folder-workspace')).toBe(false)
    expect(rows.filter((r) => r.type === 'item').map((r) => r.worktree.id)).toEqual([
      'a-standalone'
    ])
  })

  it('W12 & W15: isolates same repoId across hosts while keeping a cross-machine child under a local parent', () => {
    const localA = makeWorktree('a-local', 'repo-a', { hostId: LOCAL_EXECUTION_HOST_ID })
    const sshA = makeWorktree('a-ssh', 'repo-a', { hostId: SSH_HOST })
    const remoteChildB = makeWorktree('b-remote-child', 'repo-b', { hostId: SERVER_HOST })
    const lineageParentIdentities: SidebarLineageParentIdentities = new Map([
      [getWorktreeHostIdentity(remoteChildB), getWorktreeHostIdentity(localA)]
    ])

    const rowsInLocalA = buildProjectWindowRows({
      repos: [repoA, makeRepo('repo-a-ssh', 'Repo A SSH', SSH_HOST), repoB],
      worktrees: [localA, sshA, remoteChildB],
      lineageParentIdentities,
      projectWindowScope: { kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-a' }
    })
    // W12: a-ssh is excluded from (local, repo-a). W15: b-remote-child stays under local parent a-local.
    expect(rowsInLocalA.filter((r) => r.type === 'item').map((r) => r.worktree.id)).toEqual([
      'a-local',
      'b-remote-child'
    ])

    const rowsInSshA = buildProjectWindowRows({
      repos: [repoA, repoB],
      worktrees: [localA, sshA, remoteChildB],
      lineageParentIdentities,
      projectWindowScope: { kind: 'project', hostId: SSH_HOST, repoId: 'repo-a' }
    })
    expect(rowsInSshA.filter((r) => r.type === 'item').map((r) => r.worktree.id)).toEqual(['a-ssh'])
  })
})

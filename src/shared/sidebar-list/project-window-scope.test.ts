// Invariant tests for O1-backed project-window sidebar scoping (§3b: W1, W2, W3, W4, W10, W12, W15, W23).
import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import type { Repo } from '../repository/repo-types'
import {
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../window-ownership/window-claims'
import { NO_WORKSPACE_ROW_FILTERS } from '../workspace-view/workspace-row-filters'
import { getWorktreeHostIdentity } from '../worktree/host-qualified-identity'
import type { WorktreeLineage } from '../worktree/lineage-types'
import type { Worktree } from '../worktree/types'
import type { SidebarLineageParentIdentities } from './lineage/worktree-lineage-projection'
import {
  filterCollapsedGroupsForProjectWindow,
  filterRowsForProjectWindow,
  scopeWorktreesForProjectWindow,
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

function buildProjectWindowRows(args: {
  repos: Repo[]
  worktrees: Worktree[]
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

  const { scopedWorktrees, effectiveFilters } = scopeWorktreesForProjectWindow({
    scope: args.projectWindowScope,
    allWorktrees: args.worktrees,
    repoOf,
    defaultHostId: LOCAL_EXECUTION_HOST_ID,
    worktreeLineageById: lineageById,
    filters: {
      ...NO_WORKSPACE_ROW_FILTERS,
      ...args.filters
    }
  })
  const filters = effectiveFilters ?? NO_WORKSPACE_ROW_FILTERS
  const visibleWorktrees = selectVisibleSidebarWorktrees({
    rows: scopedWorktrees,
    ancestorByIdentity: new Map(
      scopedWorktrees
        .filter((w) => !w.isArchived)
        .map((w) => [getWorktreeHostIdentity(w), w] as const)
    ),
    rankOf: (w) => scopedWorktrees.indexOf(w),
    filters,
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
    filterRepoIds: filters.filterRepoIds
  })
  const plan = planSidebarRows({
    groupBy: args.groupBy ?? 'repo',
    sortBy: 'name',
    worktrees: visibleWorktrees,
    repoMap,
    repos: args.repos,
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
    filterRepoIds: filters.filterRepoIds
  })
  const collapsed = filterCollapsedGroupsForProjectWindow(args.collapsedGroups ?? new Set())
  return filterRowsForProjectWindow(plan.render(collapsed), args.projectWindowScope)
}

describe('project-window sidebar scoping from O1 snapshot (§3b)', () => {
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

  it('reads O1 ownerByWorkspace exclusively, hides main checkout rows, ignores main repo/host filters and collapse state, and keeps row filters (W23)', () => {
    const wsNormal = makeWorktree('a-normal', 'repo-a')
    const wsCli = makeWorktree('a-cli', 'repo-a', {
      cliProvenance: { kind: 'created-by-cli', createdAt: 1 }
    })
    const wsDefaultBranch = makeWorktree('a-main', 'repo-a', { isMainWorktree: true })
    const wsOwnedByMain = makeWorktree('a-main-owned', 'repo-a')
    const wsOther = makeWorktree('b-only', 'repo-b')

    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-2',
          windowNumber: 2,
          claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-a' }]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'a-normal')]: 'win-2',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'a-cli')]: 'win-2',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'a-main')]: 'win-2'
        // a-main-owned is absent (owned by main) — must NOT leak into win-2 even though its repoId is repo-a.
      }
    }

    const rows = buildProjectWindowRows({
      repos: [repoA, repoB],
      worktrees: [wsNormal, wsCli, wsDefaultBranch, wsOwnedByMain, wsOther],
      projectWindowScope: {
        kind: 'project',
        windowKey: 'win-2',
        hostId: LOCAL_EXECUTION_HOST_ID,
        repoId: 'repo-a',
        snapshot
      },
      filters: {
        filterRepoIds: ['repo-b'],
        visibleHostIds: [SSH_HOST],
        hideDefaultBranchWorkspace: false,
        hideCliCreatedWorkspaces: true
      },
      collapsedGroups: new Set(['repo:repo-a', 'host:local'])
    })

    expect(rows.some((r) => r.type === 'header' && r.repo?.id === 'repo-a')).toBe(true)
    expect(rows.filter((r) => r.type === 'item').map((r) => r.worktree.id)).toEqual(['a-normal'])
  })

  it('hides main checkout rows in workspace and tab windows while keeping non-main children', () => {
    const wsMain = makeWorktree('a-main', 'repo-a', { isMainWorktree: true })
    const wsChild = makeWorktree('a-child', 'repo-a')
    const lineageById = { 'a-child': makeLineage('a-child', 'a-main') }
    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-ws',
          windowNumber: 2,
          claims: [{ kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'a-main' }]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'a-main')]: 'win-ws',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'a-child')]: 'win-ws'
      }
    }

    const wsRows = buildProjectWindowRows({
      repos: [repoA],
      worktrees: [wsMain, wsChild],
      lineageById,
      projectWindowScope: {
        kind: 'workspace',
        windowKey: 'win-ws',
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: 'a-main',
        repoId: 'repo-a',
        snapshot
      }
    })
    expect(wsRows.filter((r) => r.type === 'item').map((r) => r.worktree.id)).toEqual(['a-child'])

    const tabRows = buildProjectWindowRows({
      repos: [repoA],
      worktrees: [wsMain, wsChild],
      lineageById,
      projectWindowScope: {
        kind: 'tab',
        windowKey: 'win-tab',
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: 'a-main',
        repoId: 'repo-a',
        snapshot
      }
    })
    expect(tabRows.filter((r) => r.type === 'item').map((r) => r.worktree.id)).toEqual(['a-child'])
  })

  it('W1/W4/W15: includes O1-owned cross-project/cross-machine children with project badges AND nested child workspace windows as markers', () => {
    const parentA = makeWorktree('a-parent', 'repo-a')
    const childB = makeWorktree('b-child', 'repo-b')
    const remoteChildB = makeWorktree('b-remote-child', 'repo-b', { hostId: SERVER_HOST })
    const standaloneB = makeWorktree('b-standalone', 'repo-b')
    const unrelatedPopout = makeWorktree('b-popout', 'repo-b')
    const lineageById = {
      'b-child': makeLineage('b-child', 'a-parent')
    }
    const lineageParentIdentities: SidebarLineageParentIdentities = new Map([
      [getWorktreeHostIdentity(childB), getWorktreeHostIdentity(parentA)],
      [getWorktreeHostIdentity(remoteChildB), getWorktreeHostIdentity(parentA)]
    ])

    // O1 placed a-parent into its own nested workspace window (win-3, parentWindowKey: win-2),
    // kept b-child and b-remote-child in win-2, and popped b-popout into unrelated win-4.
    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-2',
          windowNumber: 2,
          claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-a' }]
        },
        {
          windowKey: 'win-3',
          windowNumber: 3,
          parentWindowKey: 'win-2',
          claims: [{ kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'a-parent' }]
        },
        {
          windowKey: 'win-4',
          windowNumber: 4,
          claims: [{ kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'b-popout' }]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'a-parent')]: 'win-3',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'b-child')]: 'win-2',
        [workspaceIdentityOf(SERVER_HOST, 'b-remote-child')]: 'win-2',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'b-popout')]: 'win-4'
      }
    }

    const rowsInA = buildProjectWindowRows({
      repos: [repoA, repoB],
      worktrees: [parentA, childB, remoteChildB, standaloneB, unrelatedPopout],
      lineageById,
      lineageParentIdentities,
      projectWindowScope: {
        kind: 'project',
        windowKey: 'win-2',
        hostId: LOCAL_EXECUTION_HOST_ID,
        repoId: 'repo-a',
        snapshot
      }
    })
    const itemsInA = rowsInA.filter((r) => r.type === 'item')
    // Includes nested marker parent (win-3) + O1-owned cross-project & cross-machine children; excludes standaloneB and unrelated win-4.
    expect(itemsInA[0]?.worktree.id).toBe('a-parent')
    expect(
      itemsInA
        .slice(1)
        .map((r) => r.worktree.id)
        .sort()
    ).toEqual(['b-child', 'b-remote-child'])
    const childRowInA = itemsInA.find((r) => r.worktree.id === 'b-child')
    expect(childRowInA?.showProjectName).toBe(true)
    expect(childRowInA?.depth).toBe(1)
    const remoteRowInA = itemsInA.find((r) => r.worktree.id === 'b-remote-child')
    expect(remoteRowInA?.showProjectName).toBe(true)
    expect(remoteRowInA?.depth).toBe(1)
  })
})

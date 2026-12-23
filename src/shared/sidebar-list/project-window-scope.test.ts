// Invariant tests for O1-backed project-window sidebar scoping (§3b: W1, W2, W3, W4, W10, W12, W15, W23).
import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import type { FolderWorkspace } from '../folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../project/groups/project-group-types'
import type { Repo } from '../repository/repo-types'
import {
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../window-ownership/window-claims'
import { folderWorkspaceKey } from '../workspace/identity/workspace-scope'
import { NO_WORKSPACE_ROW_FILTERS } from '../workspace-view/workspace-row-filters'
import { getWorktreeHostIdentity } from '../worktree/host-qualified-identity'
import type { WorktreeLineage } from '../worktree/lineage-types'
import type { Worktree } from '../worktree/types'
import { planSidebarFeedRows } from './feed/plan-sidebar-feed-rows'
import type { SidebarFeedDomains } from './feed/sidebar-feed-domains'
import type { SidebarFeedIndex } from './feed/sidebar-feed-index'
import type { SidebarLineageParentIdentities } from './lineage/worktree-lineage-projection'
import {
  filterCollapsedGroupsForProjectWindow,
  filterReposForProjectWindow,
  filterRowsForProjectWindow,
  scopeFolderWorkspacesForProjectWindow,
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

function makeGroup(overrides: Partial<ProjectGroup> & { id: string; name: string }): ProjectGroup {
  return {
    parentPath: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function buildProjectWindowRows(args: {
  repos: Repo[]
  worktrees: Worktree[]
  lineageById?: Record<string, WorktreeLineage>
  lineageParentIdentities?: SidebarLineageParentIdentities
  projectWindowScope?: ProjectWindowScope
  filters?: Partial<typeof NO_WORKSPACE_ROW_FILTERS>
  collapsedGroups?: Set<string>
  groupBy?: 'repo' | 'none' | 'workspace-status'
  projectGroups?: ProjectGroup[]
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
    lineageParentIdentities: args.lineageParentIdentities,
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
      workspaceStatus: () => 'todo',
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
    projectGroups: scopeFolderWorkspacesForProjectWindow({
      scope: args.projectWindowScope,
      folderWorkspaces: [],
      projectGroups: args.projectGroups ?? [],
      scopedRepos: args.projectWindowScope
        ? filterReposForProjectWindow(args.repos, args.projectWindowScope)
        : args.repos
    }).scopedProjectGroups,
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
  const collapsed = args.projectWindowScope
    ? filterCollapsedGroupsForProjectWindow(
        args.collapsedGroups ?? new Set(),
        args.projectWindowScope
      )
    : (args.collapsedGroups ?? new Set())
  const rendered = plan.render(collapsed)
  return args.projectWindowScope
    ? filterRowsForProjectWindow(rendered, args.projectWindowScope)
    : rendered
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

  it('reads O1 ownerByWorkspace exclusively, keeps compact repo header, ignores main repo/host filters and a folded host, and keeps row filters (W23)', () => {
    const wsNormal = makeWorktree('a-normal', 'repo-a')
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
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'a-main')]: 'win-2'
        // a-main-owned is absent (owned by main) — must NOT leak into win-2 even though its repoId is repo-a.
      }
    }

    const rows = buildProjectWindowRows({
      repos: [repoA, repoB],
      worktrees: [wsNormal, wsDefaultBranch, wsOwnedByMain, wsOther],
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
        hideDefaultBranchWorkspace: true
      },
      collapsedGroups: new Set(['host:local', 'all'])
    })

    expect(rows.some((r) => r.type === 'header' && r.repo?.id === 'repo-a')).toBe(true)
    expect(rows.filter((r) => r.type === 'item').map((r) => r.worktree.id)).toEqual(['a-normal'])
  })

  it('matches main sidebar rows for that project verbatim (including main checkout) and scopes workspace/tab windows by lineage', () => {
    const wsMain = makeWorktree('a-main', 'repo-a', { isMainWorktree: true })
    const wsFeat = makeWorktree('a-feat', 'repo-a')
    const wsChild = makeWorktree('a-child', 'repo-a')
    const wsOtherRepo = makeWorktree('b-only', 'repo-b', { isMainWorktree: true })
    const allWorktrees = [wsMain, wsFeat, wsChild, wsOtherRepo]
    const lineageById = { 'a-child': makeLineage('a-child', 'a-feat') }
    const lineageParentIdentities: SidebarLineageParentIdentities = new Map([
      [getWorktreeHostIdentity(wsChild), getWorktreeHostIdentity(wsFeat)]
    ])

    const mainSidebarProjectRows = buildProjectWindowRows({
      repos: [repoA, repoB],
      worktrees: allWorktrees,
      lineageById,
      lineageParentIdentities,
      filters: { filterRepoIds: ['repo-a'] }
    })

    const projectSnapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-proj',
          windowNumber: 2,
          claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-a' }]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'a-main')]: 'win-proj',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'a-feat')]: 'win-proj',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'a-child')]: 'win-proj'
      }
    }
    const projectWindowRows = buildProjectWindowRows({
      repos: [repoA, repoB],
      worktrees: allWorktrees,
      lineageById,
      lineageParentIdentities,
      projectWindowScope: {
        kind: 'project',
        windowKey: 'win-proj',
        hostId: LOCAL_EXECUTION_HOST_ID,
        repoId: 'repo-a',
        snapshot: projectSnapshot
      }
    })

    const rowSignature = (rows: readonly Row[]) =>
      rows.map((row) =>
        row.type === 'header'
          ? { type: 'header', repoId: row.repo?.id ?? null }
          : row.type === 'item'
            ? { type: 'item', id: row.worktree.id, depth: row.depth }
            : { type: row.type }
      )
    expect(rowSignature(projectWindowRows)).toEqual(rowSignature(mainSidebarProjectRows))
    expect(projectWindowRows.filter((r) => r.type === 'item').map((r) => r.worktree.id)).toEqual([
      'a-main',
      'a-feat',
      'a-child'
    ])

    // Workspace and tab windows keep their lineage scope: main shows only when it is in that scope.
    const featSnapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-ws',
          windowNumber: 2,
          claims: [{ kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'a-feat' }]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'a-feat')]: 'win-ws',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'a-child')]: 'win-ws'
      }
    }
    const wsFeatRows = buildProjectWindowRows({
      repos: [repoA, repoB],
      worktrees: allWorktrees,
      lineageById,
      lineageParentIdentities,
      projectWindowScope: {
        kind: 'workspace',
        windowKey: 'win-ws',
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: 'a-feat',
        repoId: 'repo-a',
        snapshot: featSnapshot
      }
    })
    expect(wsFeatRows.filter((r) => r.type === 'item').map((r) => r.worktree.id)).toEqual([
      'a-feat',
      'a-child'
    ])

    const mainSnapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-main-ws',
          windowNumber: 2,
          claims: [{ kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'a-main' }]
        }
      ],
      ownerByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'a-main')]: 'win-main-ws'
      }
    }
    const wsMainRows = buildProjectWindowRows({
      repos: [repoA, repoB],
      worktrees: allWorktrees,
      lineageById,
      lineageParentIdentities,
      projectWindowScope: {
        kind: 'workspace',
        windowKey: 'win-main-ws',
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: 'a-main',
        repoId: 'repo-a',
        snapshot: mainSnapshot
      }
    })
    expect(wsMainRows.filter((r) => r.type === 'item').map((r) => r.worktree.id)).toEqual([
      'a-main'
    ])

    const tabMainRows = buildProjectWindowRows({
      repos: [repoA, repoB],
      worktrees: allWorktrees,
      lineageById,
      lineageParentIdentities,
      projectWindowScope: {
        kind: 'tab',
        windowKey: 'win-main-tab',
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: 'a-main',
        repoId: 'repo-a',
        snapshot: mainSnapshot
      }
    })
    expect(tabMainRows.filter((r) => r.type === 'item').map((r) => r.worktree.id)).toEqual([
      'a-main'
    ])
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

  it('shows the headers of the groups a workspace window holds something of, folded its own way', () => {
    const grouped = (id: string, projectGroupId: string | null): Repo => ({
      ...makeRepo(id, id),
      projectGroupId
    })
    const names = ['outer', 'inner', 'filtered', 'loose']
    const rows = (collapsedGroups?: Set<string>) =>
      buildProjectWindowRows({
        repos: [
          grouped('outer', 'g-outer'),
          grouped('inner', 'g-inner'),
          grouped('filtered', 'g-filtered'),
          grouped('away', 'g-away'),
          grouped('loose', null)
        ],
        worktrees: [...names, 'away'].map((name) =>
          makeWorktree(`ws-${name}`, name, { isMainWorktree: name === 'filtered' })
        ),
        projectGroups: [
          makeGroup({ id: 'g-outer', name: 'Outer' }),
          makeGroup({ id: 'g-inner', name: 'Inner', parentGroupId: 'g-outer' }),
          makeGroup({ id: 'g-filtered', name: 'Filtered' }),
          makeGroup({ id: 'g-away', name: 'Away' })
        ],
        projectWindowScope: {
          kind: 'workspace',
          windowKey: 'win-2',
          hostId: LOCAL_EXECUTION_HOST_ID,
          workspaceKey: 'ws-outer',
          repoId: 'outer',
          repoTargets: names.map((repoId) => ({ hostId: LOCAL_EXECUTION_HOST_ID, repoId })),
          snapshot: {
            claims: [],
            ownerByWorkspace: Object.fromEntries(
              names.map((name) => [
                workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, `ws-${name}`),
                'win-2'
              ])
            )
          }
        },
        filters: { hideDefaultBranchWorkspace: true },
        collapsedGroups
      }).map((row) =>
        row.type === 'header' ? row.label : row.type === 'item' ? row.worktree.id : row.type
      )

    expect(rows().join(' ')).toBe('Outer outer ws-outer Inner inner ws-inner loose ws-loose')
    expect(rows(new Set(['project-group:g-inner'])).join(' ')).toBe(
      'Outer outer ws-outer Inner loose ws-loose'
    )
  })

  it('folds the one project of a project window, but nothing in a tab window', () => {
    const rowTypes = (kind: 'project' | 'tab') => {
      const scope = {
        windowKey: 'win-2',
        hostId: LOCAL_EXECUTION_HOST_ID,
        repoId: 'repo-a',
        workspaceKey: 'a1',
        snapshot: {
          claims: [],
          ownerByWorkspace: { [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'a1')]: 'win-2' }
        }
      } as const
      return buildProjectWindowRows({
        repos: [repoA],
        worktrees: [makeWorktree('a1', 'repo-a')],
        projectWindowScope: kind === 'tab' ? { ...scope, kind } : { ...scope, kind },
        collapsedGroups: new Set(['repo:repo-a', 'project:repo:repo-a'])
      }).map(({ type }) => type)
    }

    expect(rowTypes('project')).toEqual(['header'])
    expect(rowTypes('tab')).toContain('item')
  })

  it('scopes local and SSH folder workspaces with their owning project groups and ignores inherited row filters in tab windows', () => {
    const localGroup = makeGroup({ id: 'pg-local', name: 'Local Notes' })
    const sshGroup = makeGroup({
      id: 'pg-ssh',
      name: 'Remote Notes',
      connectionId: 'ssh-box'
    })
    const otherGroup = makeGroup({ id: 'pg-other', name: 'Other' })
    const makeFolder = (overrides: Partial<FolderWorkspace>): FolderWorkspace => ({
      id: 'fw-1',
      projectGroupId: 'pg-local',
      name: 'Folder 1',
      folderPath: '/tmp/fw-1',
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 1,
      createdAt: 1,
      updatedAt: 1,
      ...overrides
    })
    const localFolder = makeFolder({ id: 'fw-1', projectGroupId: 'pg-local', name: 'Local Folder' })
    const sshFolder = makeFolder({
      id: 'fw-2',
      projectGroupId: 'pg-ssh',
      name: 'SSH Folder',
      connectionId: 'ssh-box'
    })
    const archivedFolder = makeFolder({
      id: 'fw-archived',
      projectGroupId: 'pg-local',
      isArchived: true
    })
    const emptySnapshot: WindowOwnershipSnapshot = { claims: [], ownerByWorkspace: {} }

    const emptyDomains: SidebarFeedDomains = {
      workspaces: new Map(),
      activity: new Map(),
      review: new Map(),
      creations: new Map(),
      pairedServerHosts: new Map(),
      pairedServerRows: new Map(),
      repoIcons: new Map(),
      desktop: null,
      projectCatalog: null,
      retention: null
    }
    const feedIndex: SidebarFeedIndex = {
      workspaces: [],
      worktrees: [],
      folderWorkspaces: [localFolder, sshFolder, archivedFolder],
      repoMap: new Map(),
      repoOf: () => undefined,
      lineageParentIdentities: undefined
    }
    const sshPlan = planSidebarFeedRows(
      emptyDomains,
      feedIndex,
      {
        repos: [],
        projectGroups: [localGroup, sshGroup, otherGroup],
        projectGrouping: { projects: [], projectHostSetups: [] }
      },
      {
        groupBy: 'repo',
        sortBy: 'name',
        projectOrderBy: 'manual',
        collapsedGroups: new Set(),
        filters: { ...NO_WORKSPACE_ROW_FILTERS, hideWorkspacesFromOtherDevices: true },
        workspaceHostScope: 'all',
        visibleWorkspaceHostIds: [LOCAL_EXECUTION_HOST_ID],
        workspaceStatuses: [],
        pinnedDisplayPolicy: 'single-location',
        defaultHostId: LOCAL_EXECUTION_HOST_ID,
        hostLabelOverrides: new Map(),
        localHostLabel: 'Local'
      },
      [],
      {
        projectWindowScope: {
          kind: 'tab',
          windowKey: 'win-tab',
          hostId: SSH_HOST,
          workspaceKey: folderWorkspaceKey('fw-2'),
          repoId: null,
          snapshot: emptySnapshot
        }
      }
    )
    expect(sshPlan.visibleFolderWorkspaces.map((folder) => folder.id)).toEqual(['fw-2'])
    expect(sshPlan.visibleProjectGroups.map((group) => group.id)).toEqual(['pg-ssh'])

    // Tab windows ignore inherited row filters (no filter bar) and keep their default-branch / sleeping workspace visible.
    const wsMain = makeWorktree('a-main', 'repo-a', { isMainWorktree: true })
    const wsChild = makeWorktree('b-child', 'repo-b', { hostId: SERVER_HOST })
    const tabRows = buildProjectWindowRows({
      repos: [repoA, makeRepo('repo-b', 'Repo B', SERVER_HOST)],
      worktrees: [wsMain, wsChild],
      lineageParentIdentities: new Map([
        [getWorktreeHostIdentity(wsChild), getWorktreeHostIdentity(wsMain)]
      ]),
      projectWindowScope: {
        kind: 'tab',
        windowKey: 'win-tab',
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: 'a-main',
        repoId: 'repo-a',
        snapshot: emptySnapshot
      },
      filters: {
        hideDefaultBranchWorkspace: true,
        hideSleepingWorkspaces: true,
        hideWorkspacesFromOtherDevices: true
      }
    })
    expect(tabRows.filter((r) => r.type === 'item').map((r) => r.worktree.id)).toEqual([
      'a-main',
      'b-child'
    ])
  })

  it('dedups bot workers under Projects in mixed windows while always showing directly moved bot-created workspaces', () => {
    const botHomeKey = folderWorkspaceKey('bot-home-1')
    const botHomeIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, botHomeKey)
    const botWorker = makeWorktree('a-bot-worker', 'repo-a')
    const movedBotWorker = makeWorktree('a-moved-worker', 'repo-a')
    const movedWorkerChild = makeWorktree('a-moved-child', 'repo-a')
    const plainWorkspace = makeWorktree('a-plain', 'repo-a')

    const lineageById = {
      'a-bot-worker': makeLineage('a-bot-worker', botHomeKey),
      'a-moved-worker': makeLineage('a-moved-worker', botHomeKey),
      'a-moved-child': makeLineage('a-moved-child', 'a-moved-worker')
    }
    const lineageParentIdentities: SidebarLineageParentIdentities = new Map([
      [getWorktreeHostIdentity(botWorker), botHomeIdentity],
      [getWorktreeHostIdentity(movedBotWorker), botHomeIdentity],
      [getWorktreeHostIdentity(movedWorkerChild), getWorktreeHostIdentity(movedBotWorker)]
    ])

    const snapshot: WindowOwnershipSnapshot = {
      claims: [
        {
          windowKey: 'win-mixed',
          windowNumber: 2,
          claims: [
            {
              kind: 'bot',
              hostId: LOCAL_EXECUTION_HOST_ID,
              homeWorkspaceKey: botHomeKey,
              botId: 'bot-1'
            },
            {
              kind: 'workspace',
              hostId: LOCAL_EXECUTION_HOST_ID,
              workspaceKey: 'a-moved-worker'
            },
            {
              kind: 'workspace',
              hostId: LOCAL_EXECUTION_HOST_ID,
              workspaceKey: 'a-plain'
            }
          ]
        }
      ],
      ownerByWorkspace: {
        [botHomeIdentity]: 'win-mixed',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'a-bot-worker')]: 'win-mixed',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'a-moved-worker')]: 'win-mixed',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'a-moved-child')]: 'win-mixed',
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'a-plain')]: 'win-mixed'
      }
    }

    const rows = buildProjectWindowRows({
      repos: [repoA],
      worktrees: [botWorker, movedBotWorker, movedWorkerChild, plainWorkspace],
      lineageById,
      lineageParentIdentities,
      projectWindowScope: {
        kind: 'workspace',
        windowKey: 'win-mixed',
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: 'a-moved-worker',
        workspaceKeys: ['a-moved-worker', 'a-plain'],
        workspaceTargets: [
          { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'a-moved-worker' },
          { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'a-plain' }
        ],
        botHomeIdentities: [botHomeIdentity],
        repoId: 'repo-a',
        repoTargets: [{ hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-a' }],
        snapshot
      }
    })

    const shownIds = rows.filter((r) => r.type === 'item').map((r) => r.worktree.id)
    expect(shownIds).toContain('a-moved-worker')
    expect(shownIds).toContain('a-moved-child')
    expect(shownIds).toContain('a-plain')
    expect(shownIds).not.toContain('a-bot-worker')
  })
})

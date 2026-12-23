import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../../execution-host/execution-host'
import type { Repo } from '../../repository/repo-types'
import {
  MAIN_WINDOW_KEY,
  claimedBotHomesOf,
  workspaceIdentityOf,
  type WindowClaims,
  type WindowOwnershipSnapshot
} from '../../window-ownership/window-claims'
import { resolveWorkspaceMembershipRoots } from '../../window-ownership/project-membership-roots'
import {
  desiredOwners,
  ownerByWorkspaceRecord,
  parentWindowKeyOfClaim
} from '../../window-ownership/window-owner-resolution'
import type { WorktreeLineage } from '../../worktree/lineage-types'
import type { Worktree } from '../../worktree/types'
import { planSidebarRows } from '../sidebar-row-plan'
import { getWorkspaceStatusGroupKey } from '../../workspace/status/workspace-statuses'
import type { WorktreeGroupBy } from '../row-types'
import { OTHER_WINDOWS_GROUP_KEY } from '../sections/group-keys'
import { applySidebarWindowMarkers } from './sidebar-window-markers'

function makeRepo(id: string, displayName: string, hostId?: ExecutionHostId): Repo {
  return {
    id,
    path: `/repos/${displayName}`,
    displayName,
    badgeColor: '#3b82f6',
    addedAt: 1,
    ...(hostId && hostId !== LOCAL_EXECUTION_HOST_ID ? { connectionId: hostId } : {})
  }
}

function makeWorktree(
  id: string,
  repoId: string,
  opts: {
    hostId?: ExecutionHostId
    isPinned?: boolean
    status?: string
  } = {}
): Worktree {
  return {
    id,
    repoId,
    path: `/wt/${id}`,
    head: 'abc',
    branch: `refs/heads/${id}`,
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: false,
    isUnread: false,
    isPinned: opts.isPinned ?? false,
    sortOrder: 0,
    lastActivityAt: 100,
    ...(opts.hostId ? { hostId: opts.hostId } : {}),
    ...(opts.status ? { workspaceStatus: opts.status } : {})
  }
}

function buildSnapshot(
  claims: readonly WindowClaims[],
  rows: readonly Worktree[],
  lineageById: Record<string, WorktreeLineage> = {}
): WindowOwnershipSnapshot {
  const normalizedRows: Worktree[] = rows.map((row) =>
    row.hostId ? row : { ...row, hostId: LOCAL_EXECUTION_HOST_ID }
  )
  const roots = resolveWorkspaceMembershipRoots(
    { rows: normalizedRows, lineageById },
    claimedBotHomesOf(claims)
  )
  const desired = desiredOwners(claims, normalizedRows, roots)
  const annotatedClaims: WindowClaims[] = claims.map((entry) => {
    const primary = entry.claims[0]
    const parentWindowKey =
      primary && entry.parentWindowKey === undefined
        ? parentWindowKeyOfClaim(primary, claims, roots, entry.windowKey)
        : entry.parentWindowKey
    return parentWindowKey && parentWindowKey !== MAIN_WINDOW_KEY
      ? { ...entry, parentWindowKey }
      : entry
  })
  return {
    claims: annotatedClaims,
    ownerByWorkspace: ownerByWorkspaceRecord(desired)
  }
}

function planRows(args: {
  groupBy: WorktreeGroupBy
  worktrees: Worktree[]
  repos: Repo[]
  pinnedDisplayPolicy?: 'single-location' | 'duplicate-in-groups'
  lineageById?: Record<string, WorktreeLineage>
  collapsedGroups?: Set<string>
}) {
  const repoMap = new Map(args.repos.map((r) => [r.id, r]))
  const worktreeMap = new Map(args.worktrees.map((w) => [w.id, w]))
  const plan = planSidebarRows({
    groupBy: args.groupBy,
    sortBy: 'manual',
    worktrees: args.worktrees,
    repoMap,
    repos: args.repos,
    prGroupOf: () => 'in-progress',
    workspaceStatuses: [
      { id: 'in-progress', label: 'In progress', color: '#3b82f6', icon: 'circle' },
      { id: 'in-review', label: 'In review', color: '#a855f7', icon: 'eye' }
    ],
    projectOrderBy: 'manual',
    lineageById: args.lineageById ?? {},
    worktreeMap,
    nestLineage: true,
    projectGroups: [],
    placeholderRepoIds: new Set(),
    importedWorktreesByRepo: new Map(),
    newExternalWorktreesInboxByRepo: new Map(),
    pendingCreations: [],
    folderWorkspaces: [],
    defaultHostId: LOCAL_EXECUTION_HOST_ID,
    pinnedDisplayPolicy: args.pinnedDisplayPolicy ?? 'single-location',
    filterRepoIds: []
  })
  return { repoMap, rows: plan.render(args.collapsedGroups ?? new Set()) }
}

describe('applySidebarWindowMarkers', () => {
  const repoA = makeRepo('repo-a', 'orca')
  const repoB = makeRepo('repo-b', 'acme-api')
  const wtA1 = makeWorktree('repo-a::wt1', 'repo-a', { status: 'in-progress' })
  const wtA2 = makeWorktree('repo-a::wt2', 'repo-a', { status: 'in-review' })
  const wtB1 = makeWorktree('repo-b::wt1', 'repo-b', { status: 'in-progress' })
  const wtB2 = makeWorktree('repo-b::wt2', 'repo-b', { status: 'in-review' })

  it('returns the exact input array when no non-main owners exist', () => {
    const worktrees = [wtA1, wtB1]
    const { repoMap, rows } = planRows({ groupBy: 'repo', worktrees, repos: [repoA, repoB] })
    const result = applySidebarWindowMarkers({
      rows,
      visibleWorktrees: worktrees,
      groupBy: 'repo',
      thisWindowKey: MAIN_WINDOW_KEY,
      ownership: { claims: [], ownerByWorkspace: {} },
      repoMap
    })
    expect(result).toBe(rows)
  })

  it('collapses a popped-out project to one project-window-marker row in repo mode', () => {
    const worktrees = [wtA1, wtA2, wtB1, wtB2]
    const claims: WindowClaims[] = [
      {
        windowKey: 'win-b',
        claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-b' }]
      }
    ]
    const ownership = buildSnapshot(claims, worktrees)
    const { repoMap, rows } = planRows({ groupBy: 'repo', worktrees, repos: [repoA, repoB] })

    const marked = applySidebarWindowMarkers({
      rows,
      visibleWorktrees: worktrees,
      groupBy: 'repo',
      thisWindowKey: MAIN_WINDOW_KEY,
      ownership,
      repoMap,
      repos: [repoA, repoB]
    })

    // repo-a stays expanded; repo-b collapses to one project-window-marker with both member worktrees
    expect(marked.map((r) => (r.type === 'item' ? r.worktree.id : r.type))).toEqual([
      'header',
      'repo-a::wt1',
      'repo-a::wt2',
      'project-window-marker'
    ])
    const marker = marked[3]
    expect(marker.type).toBe('project-window-marker')
    if (marker.type === 'project-window-marker') {
      expect(marker.windowKey).toBe('win-b')
      expect(marker.windowNumber).toBe(2)
      expect(marker.label).toBe('acme-api')
      expect(marker.worktreeRefs.map((ref) => ref.worktreeId)).toEqual([
        'repo-b::wt1',
        'repo-b::wt2'
      ])
    }
  })

  it('W22: moves popped-out project workspaces out of lanes into "In other windows" in non-repo modes while keeping popped-out workspaces in place', () => {
    const worktrees = [wtA1, wtA2, wtB1, wtB2]
    const claims: WindowClaims[] = [
      {
        windowKey: 'win-b',
        claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-b' }]
      },
      {
        windowKey: 'win-a2',
        claims: [
          { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo-a::wt2' }
        ]
      }
    ]
    const ownership = buildSnapshot(claims, worktrees)

    for (const groupBy of ['none', 'workspace-status', 'pr-status'] as const) {
      const { repoMap, rows } = planRows({ groupBy, worktrees, repos: [repoA, repoB] })
      const marked = applySidebarWindowMarkers({
        rows,
        visibleWorktrees: worktrees,
        groupBy,
        thisWindowKey: MAIN_WINDOW_KEY,
        ownership,
        repoMap,
        repos: [repoA, repoB]
      })

      // repo-b rows must not appear in any lane; repo-a::wt2 (workspace pop-out) stays in place
      const itemIds = marked.filter((r) => r.type === 'item').map((r) => r.worktree.id)
      expect(itemIds).toEqual(['repo-a::wt1', 'repo-a::wt2'])

      // "In other windows" header + repo-b marker sit at the bottom
      const otherHeader = marked.at(-2)
      const projectMarker = marked.at(-1)
      expect(otherHeader?.type).toBe('header')
      if (otherHeader?.type === 'header') {
        expect(otherHeader.key).toBe(OTHER_WINDOWS_GROUP_KEY)
        expect(otherHeader.icon).toEqual({ kind: 'other-windows' })
        expect(otherHeader.count).toBe(1)
      }
      expect(projectMarker?.type).toBe('project-window-marker')
      if (projectMarker?.type === 'project-window-marker') {
        expect(projectMarker.windowKey).toBe('win-b')
        expect(projectMarker.windowNumber).toBe(2)
        expect(projectMarker.worktreeRefs.map((ref) => ref.worktreeId)).toEqual([
          'repo-b::wt1',
          'repo-b::wt2'
        ])
      }
    }
  })

  it('W23: hides a collapsed project marker row when filters hide all of its workspaces', () => {
    const allWorktrees = [wtA1, wtB1]
    const filteredWorktrees = [wtA1] // filter hid repo-b::wt1
    const claims: WindowClaims[] = [
      {
        windowKey: 'win-b',
        claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-b' }]
      }
    ]
    const ownership = buildSnapshot(claims, allWorktrees)

    for (const groupBy of ['repo', 'none', 'workspace-status'] as const) {
      const { repoMap, rows } = planRows({
        groupBy,
        worktrees: filteredWorktrees,
        repos: [repoA, repoB]
      })
      const marked = applySidebarWindowMarkers({
        rows,
        visibleWorktrees: filteredWorktrees,
        groupBy,
        thisWindowKey: MAIN_WINDOW_KEY,
        ownership,
        repoMap,
        repos: [repoA, repoB],
        hasFilters: true
      })

      expect(marked.some((r) => r.type === 'project-window-marker')).toBe(false)
      expect(marked.some((r) => r.type === 'header' && r.key === OTHER_WINDOWS_GROUP_KEY)).toBe(
        false
      )
    }
  })

  it('W21: keeps both occurrences of a pinned popped-out workspace as rows in place', () => {
    const pinnedA1 = makeWorktree('repo-a::wt1', 'repo-a', { isPinned: true })
    const worktrees = [pinnedA1, wtA2]
    const claims: WindowClaims[] = [
      {
        windowKey: 'win-a1',
        claims: [
          { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo-a::wt1' }
        ]
      }
    ]
    const ownership = buildSnapshot(claims, worktrees)
    const { repoMap, rows } = planRows({
      groupBy: 'repo',
      worktrees,
      repos: [repoA],
      pinnedDisplayPolicy: 'duplicate-in-groups'
    })

    const marked = applySidebarWindowMarkers({
      rows,
      visibleWorktrees: worktrees,
      groupBy: 'repo',
      thisWindowKey: MAIN_WINDOW_KEY,
      ownership,
      repoMap
    })

    const pinnedOccurrences = marked.filter(
      (r) => r.type === 'item' && r.worktree.id === 'repo-a::wt1'
    )
    expect(pinnedOccurrences).toHaveLength(2)
    expect(
      ownership.ownerByWorkspace[workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo-a::wt1')]
    ).toBe('win-a1')
  })

  it('W1/W2: cross-project child follows lineage root ownership, not its own repoId', () => {
    const parentInA = { ...wtA1, instanceId: 'inst-a1' }
    const childInB = { ...makeWorktree('repo-b::child', 'repo-b'), instanceId: 'inst-b-child' }
    const worktrees = [parentInA, childInB, wtB1]
    const lineageById = {
      'repo-b::child': {
        worktreeId: 'repo-b::child',
        worktreeInstanceId: 'inst-b-child',
        parentWorktreeId: 'repo-a::wt1',
        parentWorktreeInstanceId: 'inst-a1',
        origin: 'orchestration' as const,
        capture: { source: 'explicit-cli-flag' as const, confidence: 'explicit' as const },
        createdAt: 1
      }
    }

    // W2: Project B popped out -> childInB stays in main under A!
    const ownershipB = buildSnapshot(
      [
        {
          windowKey: 'win-b',
          claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-b' }]
        }
      ],
      worktrees,
      lineageById
    )
    const { repoMap, rows: noneRows } = planRows({
      groupBy: 'none',
      worktrees,
      repos: [repoA, repoB],
      lineageById
    })
    const markedW2 = applySidebarWindowMarkers({
      rows: noneRows,
      visibleWorktrees: worktrees,
      groupBy: 'none',
      thisWindowKey: MAIN_WINDOW_KEY,
      ownership: ownershipB,
      repoMap
    })
    expect(markedW2.filter((r) => r.type === 'item').map((r) => r.worktree.id)).toEqual([
      'repo-a::wt1',
      'repo-b::child'
    ])
    const bMarker = markedW2.find((r) => r.type === 'project-window-marker')
    expect(
      bMarker?.type === 'project-window-marker' && bMarker.worktreeRefs.map((x) => x.worktreeId)
    ).toEqual(['repo-b::wt1'])
  })

  it('LOW 9: folds a nested child workspace window into its popped project marker in repo mode without stray rows (and keeps pinned + flat markers)', () => {
    const pinnedB2 = makeWorktree('repo-b::wt2', 'repo-b', { isPinned: true })
    const worktrees = [wtA1, wtB1, pinnedB2]
    const claims: WindowClaims[] = [
      {
        windowKey: 'win-b',
        claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-b' }]
      },
      {
        windowKey: 'win-b2',
        claims: [
          { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo-b::wt2' }
        ]
      }
    ]
    const ownership = buildSnapshot(claims, worktrees)

    // Repo mode: no stray headerless repo-b::wt2 row after the project marker; pinned occurrence stays visible (W21).
    const { repoMap, rows: repoRows } = planRows({
      groupBy: 'repo',
      worktrees,
      repos: [repoA, repoB],
      pinnedDisplayPolicy: 'duplicate-in-groups'
    })
    const markedRepo = applySidebarWindowMarkers({
      rows: repoRows,
      visibleWorktrees: worktrees,
      groupBy: 'repo',
      thisWindowKey: MAIN_WINDOW_KEY,
      ownership,
      repoMap
    })
    const repoItemRows = markedRepo.filter((r) => r.type === 'item')
    // Only pinned repo-b::wt2 (in Pinned) and repo-a::wt1 (in repo-a) remain as item rows.
    expect(repoItemRows.map((r) => r.worktree.id)).toEqual(['repo-b::wt2', 'repo-a::wt1'])
    const marker = markedRepo.find((r) => r.type === 'project-window-marker')
    expect(
      marker?.type === 'project-window-marker' && marker.worktreeRefs.map((x) => x.worktreeId)
    ).toEqual(['repo-b::wt1', 'repo-b::wt2'])

    // Flat mode: child workspace window remains in place in its lane as a workspace marker row (W22).
    const { rows: flatRows } = planRows({
      groupBy: 'none',
      worktrees: [wtA1, wtB1, wtB2],
      repos: [repoA, repoB]
    })
    const markedFlat = applySidebarWindowMarkers({
      rows: flatRows,
      visibleWorktrees: [wtA1, wtB1, wtB2],
      groupBy: 'none',
      thisWindowKey: MAIN_WINDOW_KEY,
      ownership,
      repoMap
    })
    expect(markedFlat.filter((r) => r.type === 'item').map((r) => r.worktree.id)).toEqual([
      'repo-a::wt1',
      'repo-b::wt2'
    ])
  })

  it('LOW 10: decrements collapsed flat lane counts for popped-out SSH workspaces using hostWorktreeIds', () => {
    const sshHost: ExecutionHostId = 'ssh:build-box'
    const sshRepo = makeRepo('repo-ssh', 'remote-app', sshHost)
    const localWt = makeWorktree('repo-a::wt1', 'repo-a', { status: 'in-progress' })
    const sshWt = makeWorktree('repo-ssh::wt1', 'repo-ssh', {
      hostId: sshHost,
      status: 'in-progress'
    })
    const worktrees = [localWt, sshWt]
    const claims: WindowClaims[] = [
      {
        windowKey: 'win-ssh',
        claims: [{ kind: 'project', hostId: sshHost, repoId: 'repo-ssh' }]
      }
    ]
    const ownership = buildSnapshot(claims, worktrees)
    const statusGroupKey = getWorkspaceStatusGroupKey('in-progress')
    const collapsedGroups = new Set([statusGroupKey])
    const { repoMap, rows } = planRows({
      groupBy: 'workspace-status',
      worktrees,
      repos: [repoA, sshRepo],
      collapsedGroups
    })
    const marked = applySidebarWindowMarkers({
      rows,
      visibleWorktrees: worktrees,
      groupBy: 'workspace-status',
      thisWindowKey: MAIN_WINDOW_KEY,
      ownership,
      repoMap,
      repos: [repoA, sshRepo],
      collapsedGroups
    })

    const statusHeader = marked.find((r) => r.type === 'header' && r.key === statusGroupKey)
    expect(statusHeader?.type === 'header' ? statusHeader.count : -1).toBe(1)
    expect(statusHeader?.type === 'header' ? statusHeader.worktreeIds : []).toEqual(['repo-a::wt1'])
    expect(
      statusHeader?.type === 'header' ? statusHeader.hostWorktreeIds?.has(sshHost) : true
    ).toBe(false)
  })

  it('drops a popped-out repo from the header of the project that groups it', () => {
    const claims: WindowClaims[] = [
      {
        windowKey: 'win-b',
        claims: [{ kind: 'project', hostId: LOCAL_EXECUTION_HOST_ID, repoId: 'repo-b' }]
      }
    ]
    const marked = applySidebarWindowMarkers({
      rows: [
        {
          type: 'header',
          key: 'project:shared',
          count: 0,
          icon: { kind: 'project' },
          repo: repoA,
          hostRepoIds: new Map([[LOCAL_EXECUTION_HOST_ID, ['repo-a', 'repo-b']]])
        }
      ],
      visibleWorktrees: [],
      groupBy: 'repo',
      thisWindowKey: MAIN_WINDOW_KEY,
      ownership: buildSnapshot(claims, []),
      repoMap: new Map([repoA, repoB].map((repo) => [repo.id, repo])),
      repos: [repoA, repoB]
    })

    const header = marked.find((row) => row.type === 'header')
    expect(header?.type === 'header' && header.hostRepoIds?.get(LOCAL_EXECUTION_HOST_ID)).toEqual([
      'repo-a'
    ])
  })
})

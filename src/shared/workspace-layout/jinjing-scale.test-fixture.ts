// Deterministic Jinjing-scale profile builder (3,925 worktrees, 366 repos, 8 partitions, 1,850 leaves).

import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../orca-profiles/constants'
import type { Repo } from '../repository/repo-types'
import type { WorkspaceSessionState } from '../workspace-session/workspace-session-state-types'
import type { Worktree } from '../worktree/types'

export const JINJING_SCALE = {
  worktrees: 3_925,
  repos: 366,
  partitions: 8,
  leaves: 1_850
} as const

export const JINJING_HOST_IDS: readonly ExecutionHostId[] = [
  LOCAL_EXECUTION_HOST_ID,
  'ssh:target-1',
  'ssh:target-2',
  'ssh:target-3',
  'ssh:target-4',
  'runtime:env-1',
  'runtime:env-2',
  'runtime:env-3'
]

export const JINJING_MAIN_OWNED_HOST_IDS: readonly ExecutionHostId[] = JINJING_HOST_IDS.slice(0, 5)

export type JinjingScaleProfile = {
  readonly hostIds: readonly ExecutionHostId[]
  readonly repos: readonly Repo[]
  readonly worktreesByRepo: Record<string, Worktree[]>
  readonly worktreesByHost: ReadonlyMap<ExecutionHostId, readonly string[]>
  readonly hostByWorktree: ReadonlyMap<string, ExecutionHostId>
  readonly sessionsByHost: Map<ExecutionHostId, WorkspaceSessionState>
  readonly leafCount: number
}

function makeRepo(index: number, hostId: ExecutionHostId): Repo {
  const connectionId = hostId.startsWith('ssh:') ? hostId.slice(4) : undefined
  return {
    id: `repo-${index}`,
    path: `/work/repo-${index}`,
    displayName: `repo-${index}`,
    badgeColor: '#60a5fa',
    addedAt: 1_700_000_000_000 + index,
    executionHostId: hostId,
    ...(connectionId ? { connectionId } : {})
  }
}

function makeWorktree(repo: Repo, index: number, hostId: ExecutionHostId): Worktree {
  const worktreeId = `${repo.id}::/work/${repo.id}/wt-${index}`
  return {
    id: worktreeId,
    repoId: repo.id,
    path: `/work/${repo.id}/wt-${index}`,
    head: '0000000000000000000000000000000000000000',
    branch: `refs/heads/feat-${index}`,
    isBare: false,
    isMainWorktree: index === 0,
    displayName: `feat-${index}`,
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: index,
    lastActivityAt: 1_700_000_000_000 + index,
    hostId,
    ...(hostId.startsWith('runtime:') ? { runtimeOwnerEnvironmentId: hostId.slice(8) } : {})
  }
}

function emptyPartitionSession(): WorkspaceSessionState {
  return {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    unifiedTabs: {},
    tabGroups: {},
    tabGroupLayouts: {},
    activeTabIdByWorktree: {},
    activeGroupIdByWorktree: {},
    activeFileIdByWorktree: {},
    activeBrowserTabIdByWorktree: {},
    activeTabTypeByWorktree: {},
    lastVisitedAtByWorktreeId: {},
    defaultTerminalTabsAppliedByWorktreeId: {},
    openFilesByWorktree: {},
    browserTabsByWorktree: {},
    browserPagesByWorkspace: {}
  }
}

export function buildJinjingScaleProfile(): JinjingScaleProfile {
  const repos: Repo[] = []
  const worktreesByRepo: Record<string, Worktree[]> = {}
  const worktreesByHost = new Map<ExecutionHostId, string[]>(
    JINJING_HOST_IDS.map((hostId) => [hostId, []])
  )
  const hostByWorktree = new Map<string, ExecutionHostId>()

  for (let repoIndex = 0; repoIndex < JINJING_SCALE.repos; repoIndex += 1) {
    const hostId = JINJING_HOST_IDS[repoIndex % JINJING_HOST_IDS.length]!
    const repo = makeRepo(repoIndex, hostId)
    repos.push(repo)
    worktreesByRepo[repo.id] = []
  }

  for (let wtIndex = 0; wtIndex < JINJING_SCALE.worktrees; wtIndex += 1) {
    const repo = repos[wtIndex % repos.length]!
    const hostId = repo.executionHostId!
    const wt = makeWorktree(repo, wtIndex, hostId)
    worktreesByRepo[repo.id]!.push(wt)
    worktreesByHost.get(hostId)!.push(wt.id)
    hostByWorktree.set(wt.id, hostId)
  }

  const sessionsByHost = new Map<ExecutionHostId, WorkspaceSessionState>()
  let remainingLeaves = JINJING_SCALE.leaves
  let totalLeaves = 0

  for (const hostId of JINJING_HOST_IDS) {
    const session = emptyPartitionSession()
    const safeHost = hostId.replace(/[^a-zA-Z0-9_-]/g, '_')
    const wtIds = worktreesByHost.get(hostId)!
    const isMainOwned = !hostId.startsWith('runtime:')
    for (let i = 0; i < wtIds.length; i += 1) {
      const ws = wtIds[i]!
      session.lastVisitedAtByWorktreeId![ws] = 1_700_000_000_000 + i
      session.defaultTerminalTabsAppliedByWorktreeId![ws] = true
      if (!isMainOwned || remainingLeaves <= 0) {
        continue
      }
      remainingLeaves -= 1
      totalLeaves += 1
      const tabId = `tab-${safeHost}-${i}`
      const groupId = `grp-${safeHost}-${i}`
      const leafId = `leaf-${safeHost}-${i}`
      session.tabsByWorktree[ws] = [
        {
          id: tabId,
          ptyId: null,
          worktreeId: ws,
          title: `Terminal ${i}`,
          defaultTitle: 'Terminal 1',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1_700_000_000_000 + i
        }
      ]
      session.terminalLayoutsByTabId[tabId] = {
        root: { type: 'leaf', leafId },
        activeLeafId: leafId,
        expandedLeafId: null,
        ptyIdsByLeafId: {}
      }
      session.unifiedTabs![ws] = [
        {
          id: tabId,
          entityId: tabId,
          contentType: 'terminal',
          label: `Terminal ${i}`,
          groupId,
          worktreeId: ws,
          executionHostId: hostId,
          sortOrder: 0,
          createdAt: 1_700_000_000_000 + i,
          customLabel: null,
          color: null
        }
      ]
      session.tabGroups![ws] = [
        { id: groupId, worktreeId: ws, activeTabId: tabId, tabOrder: [tabId] }
      ]
      session.tabGroupLayouts![ws] = { type: 'leaf', groupId }
      session.activeTabIdByWorktree![ws] = tabId
      session.activeGroupIdByWorktree![ws] = groupId
      session.activeFileIdByWorktree![ws] = null
      session.activeBrowserTabIdByWorktree![ws] = null
      session.activeTabTypeByWorktree![ws] = 'terminal'
    }
    sessionsByHost.set(hostId, session)
  }

  return {
    hostIds: JINJING_HOST_IDS,
    repos,
    worktreesByRepo,
    worktreesByHost,
    hostByWorktree,
    sessionsByHost,
    leafCount: totalLeaves
  }
}

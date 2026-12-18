import type { AgentStatusRows } from '../../agent-status/contracts/agent-status-rows'
import type { Repo } from '../../repository/repo-types'
import type { TerminalLayoutSnapshot, TerminalTab } from '../../workspace-layout/terminal-tab-types'
import type { Worktree } from '../../worktree/types'
import type { MigrationUnsupportedPtyEntry } from '../../agent-status/contracts/agent-status-ipc-payload'
import { tabHasLivePty } from '../../workspace-layout/terminal-surfaces/tab-has-live-pty'
import { getRuntimePathBasename } from '../../file-access/cross-platform-path'
import {
  buildWorkspaceRowComparator,
  compareRecentActivityWithCreateGrace,
  recentActivityWithCreateGrace,
  type WorkspaceSortBy as SortBy
} from '../../workspace-view/workspace-row-sort'
import { compareCodePoints, compareSidebarText } from './text-order'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import {
  IDLE,
  hasFreshAttributedAgentStatus,
  type SmartAttentionTab,
  type WorktreeAttention
} from './smart-attention'
import { EMPTY_ATTENTION_MAP, buildSparseAttentionByWorktree } from './smart-attention-scan'
import { smartSortPhase } from './smart-sort-phase'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../feed/sidebar-inputs-switch'
import { compareRecentStamps, compareSmartStamps, recentStamp } from './stamp-order'

/** Recent-sort rank: `lastActivityAt`, floored at `createdAt + CREATE_GRACE_MS` while that window is open. */
export function effectiveRecentActivity(worktree: Worktree, now: number): number {
  return recentActivityWithCreateGrace(worktree.lastActivityAt, worktree.createdAt, now)
}

export type WorktreeSortLabelInput = Pick<Worktree, 'displayName' | 'path' | 'id' | 'hostId'>

function trimIfNeeded(value: string): string {
  const len = value.length
  if (len === 0) {
    return ''
  }
  const first = value.charCodeAt(0)
  const last = value.charCodeAt(len - 1)
  if (first > 32 && first < 127 && last > 32 && last < 127) {
    return value
  }
  return value.trim()
}

export function getWorktreeSortLabel(worktree: WorktreeSortLabelInput): string {
  const displayName =
    typeof worktree.displayName === 'string' ? trimIfNeeded(worktree.displayName) : ''
  if (displayName) {
    return displayName
  }

  // Persisted/remote rows may omit displayName briefly after a rename clear; keep sorting render-safe.
  const pathLabel =
    typeof worktree.path === 'string' ? trimIfNeeded(getRuntimePathBasename(worktree.path)) : ''
  return pathLabel || worktree.id
}

/** Precompute labels once for O(1) comparisons. Key by row object: same-ID cross-host rows can have different labels (STA-4343). */
export type WorktreeSortLabels = ReadonlyMap<WorktreeSortLabelInput, string>

export function buildWorktreeSortLabels<T extends WorktreeSortLabelInput>(
  worktrees: readonly T[]
): Map<WorktreeSortLabelInput, string> {
  const labels = new Map<WorktreeSortLabelInput, string>()
  for (const worktree of worktrees) {
    labels.set(worktree, getWorktreeSortLabel(worktree))
  }
  return labels
}

export function compareWorktreeSortLabel(
  a: WorktreeSortLabelInput,
  b: WorktreeSortLabelInput,
  labels?: WorktreeSortLabels
): number {
  return (
    compareSidebarText(
      labels?.get(a) ?? getWorktreeSortLabel(a),
      labels?.get(b) ?? getWorktreeSortLabel(b)
    ) || compareCodePoints(getWorktreeHostIdentity(a), getWorktreeHostIdentity(b))
  )
}

function worktreeSortReads(
  repoMap: Map<string, Pick<Repo, 'displayName'>>,
  labels: WorktreeSortLabels | undefined
) {
  let lazyLabels: Map<WorktreeSortLabelInput, string> | undefined
  const label = labels
    ? (worktree: Worktree): string => labels.get(worktree) ?? getWorktreeSortLabel(worktree)
    : (worktree: Worktree): string => {
        let cached = lazyLabels?.get(worktree)
        if (cached === undefined) {
          cached = getWorktreeSortLabel(worktree)
          ;(lazyLabels ??= new Map()).set(worktree, cached)
        }
        return cached
      }
  return {
    label,
    identity: getWorktreeHostIdentity,
    repoLabel: (worktree: Worktree) => repoMap.get(worktree.repoId)?.displayName ?? '',
    // Legacy users have sortOrder but no manualOrder; seed Manual from saved order instead of alphabetizing.
    manualRank: (worktree: Worktree) => worktree.manualOrder ?? worktree.sortOrder
  }
}

function buildStampComparator(
  sortBy: SortBy,
  repoMap: Map<string, Pick<Repo, 'displayName'>>,
  labels: WorktreeSortLabels | undefined
): (a: Worktree, b: Worktree) => number {
  return buildWorkspaceRowComparator<Worktree>(sortBy, {
    ...worktreeSortReads(repoMap, labels),
    recentActivity: recentStamp,
    compareRecent: compareRecentStamps,
    compareSmart: compareSmartStamps
  })
}

/** Sorts in place by the owning hosts' stamps, reading no clock: the order every stamp reader shares. */
export function sortWorktreesByStamps<W extends Worktree>(
  worktrees: W[],
  sortBy: SortBy,
  repoMap: Map<string, Pick<Repo, 'displayName'>>
): W[] {
  return worktrees.sort(buildStampComparator(sortBy, repoMap, undefined))
}

/** Require the precomputed attention map: omission would silently reduce Smart to idle/recent ordering. */
export function buildWorktreeComparator(
  sortBy: SortBy,
  repoMap: Map<string, Pick<Repo, 'displayName'>>,
  now: number,
  attentionByWorktree: Map<string, WorktreeAttention>,
  labels?: WorktreeSortLabels
): (a: Worktree, b: Worktree) => number {
  // Switch point: Recent and Smart read the owning host's stamps, with no clock.
  if (ORCA_SIDEBAR_INPUTS_IS_MAIN) {
    return buildStampComparator(sortBy, repoMap, labels)
  }
  return buildWorkspaceRowComparator<Worktree>(sortBy, {
    ...worktreeSortReads(repoMap, labels),
    recentActivity: (worktree) => effectiveRecentActivity(worktree, now),
    compareRecent: (a, b) =>
      compareRecentActivityWithCreateGrace(
        a.lastActivityAt,
        a.createdAt,
        b.lastActivityAt,
        b.createdAt,
        now
      ),
    compareSmart: (a, b) => {
      const aw = attentionByWorktree.get(a.id) ?? IDLE
      const bw = attentionByWorktree.get(b.id) ?? IDLE
      if (aw.cls !== bw.cls) {
        // Lower class outranks higher.
        return aw.cls - bw.cls
      }
      if (aw.attentionTimestamp > bw.attentionTimestamp) {
        // Latest attention wins within a class (Smi return avoids HeapNumber boxing).
        return -1
      }
      if (aw.attentionTimestamp < bw.attentionTimestamp) {
        return 1
      }
      // Idle falls back to recency/create grace before labels.
      return compareRecentActivityWithCreateGrace(
        a.lastActivityAt,
        a.createdAt,
        b.lastActivityAt,
        b.createdAt,
        now
      )
    }
  })
}

/** Share palette/sidebar Smart ordering: class then attention time; without live evidence use saved sortOrder.
 * Require hook/title/PTY sources so omitted callers cannot silently disable attention or hookless fallback. */
export function sortWorktreesSmart(
  worktrees: Worktree[],
  tabsByWorktree: Record<string, TerminalTab[]>,
  repoMap: Map<string, Repo>,
  agentStatusByPaneKey: AgentStatusRows,
  runtimePaneTitlesByTabId: Record<string, Record<number, string>>,
  ptyIdsByTabId: Record<string, string[]>,
  migrationUnsupportedByPtyId?: Record<string, MigrationUnsupportedPtyEntry>,
  terminalLayoutsByTabId?: Record<string, TerminalLayoutSnapshot>
): Worktree[] {
  return rankWorktreesForSort({
    worktrees: [...worktrees],
    sortBy: 'smart',
    latched: false,
    repoMap,
    now: Date.now(),
    sources: {
      tabsByWorktree,
      agentStatusByPaneKey,
      runtimePaneTitlesByTabId,
      ptyIdsByTabId,
      migrationUnsupportedByPtyId,
      terminalLayoutsByTabId
    }
  }).sorted
}

/** What a Smart sort reads besides the rows; the window passes its store, main its own records. */
export type SmartSortSources = {
  tabsByWorktree: Record<string, readonly SmartAttentionTab[]>
  attentionForWorktree?: (
    worktree: Pick<Worktree, 'id' | 'lastActivityAt'>,
    now: number
  ) => WorktreeAttention
  hasFreshAttributedStatus?: () => boolean
  agentStatusByPaneKey: AgentStatusRows
  runtimePaneTitlesByTabId: Record<string, Record<number, string>>
  ptyIdsByTabId: Record<string, string[]>
  migrationUnsupportedByPtyId?: Record<string, MigrationUnsupportedPtyEntry>
  terminalLayoutsByTabId?: Record<string, TerminalLayoutSnapshot>
}

/** For stamp-sorted callers: the stamps need no live terminal or agent sources. */
export const NO_LIVE_SMART_SORT_SOURCES: SmartSortSources = Object.freeze({
  tabsByWorktree: {},
  agentStatusByPaneKey: {},
  runtimePaneTitlesByTabId: {},
  ptyIdsByTabId: {}
})

export type WorktreeSortRanking<W extends Worktree> = {
  sorted: W[]
  /** True when this sort found the live signal that latches Smart for the list's lifetime. */
  detectedLiveSmartSignal: boolean
}

function hasAnyLivePtyInTabs(
  tabsByWorktree: Record<string, readonly SmartAttentionTab[]>,
  ptyIdsByTabId: Record<string, string[]>
): boolean {
  for (const worktreeId in tabsByWorktree) {
    if (!Object.hasOwn(tabsByWorktree, worktreeId)) {
      continue
    }
    const tabs = tabsByWorktree[worktreeId]
    for (let i = 0; i < tabs.length; i += 1) {
      if (tabHasLivePty(ptyIdsByTabId, tabs[i].id)) {
        return true
      }
    }
  }
  return false
}

/** One frozen order for the active mode; the window and main both sort through here. */
export function rankWorktreesForSort<W extends Worktree>(args: {
  /** Non-archived rows; sorted in place. */
  worktrees: W[]
  sortBy: SortBy
  latched: boolean
  repoMap: Map<string, Pick<Repo, 'displayName'>>
  now: number
  sources: SmartSortSources
}): WorktreeSortRanking<W> {
  const { worktrees, sortBy, now, sources } = args
  // Switch point: stamps need no cold phase, latch or attention map.
  if (ORCA_SIDEBAR_INPUTS_IS_MAIN) {
    worktrees.sort(buildStampComparator(sortBy, args.repoMap, undefined))
    return { sorted: worktrees, detectedLiveSmartSignal: false }
  }
  let detectedLiveSmartSignal = false

  // Why cold-start detection: agent-status hydrates async, so the warm comparator would collapse all to Class 4; keep the persisted order until a live signal appears.
  if (smartSortPhase(sortBy, args.latched) === 'cold') {
    // Why tabHasLivePty over tab.ptyId: slept terminals keep tab.ptyId as a wake hint, so it'd falsely keep cold-start ordering off.
    const hasAnyLivePty = hasAnyLivePtyInTabs(sources.tabsByWorktree, sources.ptyIdsByTabId)
    if (
      hasAnyLivePty ||
      (sources.hasFreshAttributedStatus?.() ??
        hasFreshAttributedAgentStatus(
          sources.agentStatusByPaneKey,
          now,
          sources.tabsByWorktree,
          sources.ptyIdsByTabId
        ))
    ) {
      detectedLiveSmartSignal = true
    } else {
      let lazyLabels: Map<WorktreeSortLabelInput, string> | undefined
      const labelOf = (w: Worktree): string => {
        let cached = lazyLabels?.get(w)
        if (cached === undefined) {
          cached = getWorktreeSortLabel(w)
          ;(lazyLabels ??= new Map()).set(w, cached)
        }
        return cached
      }
      worktrees.sort(
        (a, b) =>
          b.sortOrder - a.sortOrder ||
          compareSidebarText(labelOf(a), labelOf(b)) ||
          compareCodePoints(getWorktreeHostIdentity(a), getWorktreeHostIdentity(b))
      )
      return { sorted: worktrees, detectedLiveSmartSignal: false }
    }
  }

  // Why precompute: hot sort — build the sparse attention map once so the O(N log N) comparator does O(1) lookups; absent entries default to IDLE.
  const attentionByWorktree =
    sortBy === 'smart'
      ? buildSparseAttentionByWorktree(worktrees, sources, now)
      : EMPTY_ATTENTION_MAP
  worktrees.sort(buildWorktreeComparator(sortBy, args.repoMap, now, attentionByWorktree, undefined))
  return { sorted: worktrees, detectedLiveSmartSignal }
}

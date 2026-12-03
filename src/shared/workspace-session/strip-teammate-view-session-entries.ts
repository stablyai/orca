// Shared guard and cleanup for teammate-view session leaks: a teammate-view host id must never be
// saved as active focus, and no tab backed by a remote:teammate-view... PTY may be persisted or loaded.
import { isPersonWorkspaceKey } from '../workspace/identity/person-workspace-key'
import {
  isTeammateViewHostId,
  isTeammateViewOwner,
  isTeammateViewPtyId
} from '../workspace/identity/teammate-view-owner-name'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../workspace/identity/workspace-scope'
import { isWorktreeHostIdentity } from '../worktree/host-qualified-identity'
import type { WorkspaceSessionState } from './workspace-session-state-types'

/** Whether a session's active focus names a teammate view (by person key or teammate-view host id). */
export function hasTeammateViewFocus(session: Partial<WorkspaceSessionState> | undefined): boolean {
  return (
    isPersonWorkspaceKey(session?.activeWorktreeId) ||
    isPersonWorkspaceKey(session?.activeWorkspaceKey) ||
    isTeammateViewHostId(session?.activeWorkspaceExecutionHostId)
  )
}

/** Whether a `lastVisitedAtByWorktreeId` key names a teammate view (person key or host-qualified view). */
export function isTeammateViewVisitKey(key: string): boolean {
  if (isPersonWorkspaceKey(normalizeWorkspaceSessionKeyToWorkspaceId(key))) {
    return true
  }
  return isWorktreeHostIdentity(key) && isTeammateViewHostId(key.slice(0, key.indexOf('|')))
}

function paneKeyTabId(paneKey: string): string | null {
  const separator = paneKey.lastIndexOf(':')
  return separator > 0 ? paneKey.slice(0, separator) : null
}

function layoutHasTeammateViewPty(
  layout: { ptyIdsByLeafId?: Record<string, string> } | undefined
): boolean {
  return Boolean(
    layout?.ptyIdsByLeafId && Object.values(layout.ptyIdsByLeafId).some(isTeammateViewPtyId)
  )
}

function collectInto(session: Partial<WorkspaceSessionState> | undefined, ids: Set<string>): void {
  if (!session) {
    return
  }
  for (const tabs of Object.values(session.tabsByWorktree ?? {})) {
    for (const tab of tabs) {
      if (isTeammateViewPtyId(tab.ptyId)) {
        ids.add(tab.id)
      }
    }
  }
  for (const [tabId, layout] of Object.entries(session.terminalLayoutsByTabId ?? {})) {
    if (layoutHasTeammateViewPty(layout)) {
      ids.add(tabId)
    }
  }
  for (const tabs of Object.values(session.unifiedTabs ?? {})) {
    for (const tab of tabs) {
      if (isTeammateViewHostId(tab.executionHostId) || ids.has(tab.id) || ids.has(tab.entityId)) {
        ids.add(tab.id)
        if (tab.contentType === 'terminal') {
          ids.add(tab.entityId)
        }
      }
    }
  }
}

/** Tab ids in `session` (and optional `stored` baseline) backed by a teammate-view PTY or host id. */
export function collectTeammateViewTabIds(
  session: Partial<WorkspaceSessionState> | undefined,
  stored?: Partial<WorkspaceSessionState>
): Set<string> {
  const ids = new Set<string>()
  collectInto(stored, ids)
  collectInto(session, ids)
  return ids
}

function filterRecord<T>(
  record: Record<string, T> | undefined,
  drop: (key: string, value: T) => boolean
): Record<string, T> | undefined {
  if (!record || !Object.entries(record).some(([k, v]) => drop(k, v))) {
    return record
  }
  return Object.fromEntries(Object.entries(record).filter(([k, v]) => !drop(k, v)))
}

function filterWorktreeArrays<T>(
  record: Record<string, T[]> | undefined,
  keep: (item: T) => boolean,
  onChanged?: (worktreeId: string, remaining: T[]) => void
): Record<string, T[]> | undefined {
  if (!record) {
    return record
  }
  let changed = false
  const filtered: Record<string, T[]> = {}
  for (const [worktreeId, items] of Object.entries(record)) {
    const kept = items.filter(keep)
    if (kept.length !== items.length) {
      changed = true
      onChanged?.(worktreeId, kept)
      if (kept.length > 0) {
        filtered[worktreeId] = kept
      }
    } else {
      filtered[worktreeId] = items
    }
  }
  return changed ? filtered : record
}

/**
 * Strips tabs backed by `remote:teammate-view...` PTYs (plus their layouts, groups, pane records,
 * and teammate-view open files/visit keys). Returns `session` unchanged when nothing matched.
 */
export function stripTeammateViewSessionTabs<T extends Partial<WorkspaceSessionState>>(
  session: T,
  leakedTabIds: ReadonlySet<string>
): T {
  const next: Partial<WorkspaceSessionState> = {}
  const remainingFirstTabByWorktree = new Map<string, string | null>()
  const assign = <K extends keyof WorkspaceSessionState>(
    field: K,
    value: WorkspaceSessionState[K] | undefined
  ): void => {
    if (value !== session[field]) {
      next[field] = value
    }
  }

  assign(
    'tabsByWorktree',
    filterWorktreeArrays(
      session.tabsByWorktree,
      (tab) => !leakedTabIds.has(tab.id) && !isTeammateViewPtyId(tab.ptyId),
      (worktreeId, kept) => remainingFirstTabByWorktree.set(worktreeId, kept[0]?.id ?? null)
    )
  )
  assign(
    'unifiedTabs',
    filterWorktreeArrays(
      session.unifiedTabs,
      (tab) =>
        !leakedTabIds.has(tab.id) &&
        !leakedTabIds.has(tab.entityId) &&
        !isTeammateViewHostId(tab.executionHostId),
      (worktreeId, kept) => {
        if (!remainingFirstTabByWorktree.has(worktreeId)) {
          remainingFirstTabByWorktree.set(worktreeId, kept[0]?.id ?? null)
        }
      }
    )
  )

  const emptiedGroupWorktrees = new Set<string>()
  if (session.tabGroups && leakedTabIds.size > 0) {
    let changed = false
    const filtered: NonNullable<WorkspaceSessionState['tabGroups']> = {}
    for (const [worktreeId, groups] of Object.entries(session.tabGroups)) {
      let worktreeChanged = false
      const nextGroups = groups.map((group) => {
        const tabOrder = group.tabOrder.filter((id) => !leakedTabIds.has(id))
        const recentTabIds = group.recentTabIds?.filter((id) => !leakedTabIds.has(id))
        const activeDropped = group.activeTabId !== null && leakedTabIds.has(group.activeTabId)
        if (
          tabOrder.length === group.tabOrder.length &&
          recentTabIds?.length === group.recentTabIds?.length &&
          !activeDropped
        ) {
          return group
        }
        worktreeChanged = true
        return {
          ...group,
          tabOrder,
          ...(recentTabIds !== undefined ? { recentTabIds } : {}),
          activeTabId: activeDropped ? (tabOrder[0] ?? null) : group.activeTabId
        }
      })
      if (worktreeChanged) {
        changed = true
        if (nextGroups.every((group) => group.tabOrder.length === 0)) {
          emptiedGroupWorktrees.add(worktreeId)
        } else {
          filtered[worktreeId] = nextGroups
        }
      } else {
        filtered[worktreeId] = groups
      }
    }
    if (changed) {
      next.tabGroups = filtered
    }
  }

  if (emptiedGroupWorktrees.size > 0) {
    assign(
      'tabGroupLayouts',
      filterRecord(session.tabGroupLayouts, (wt) => emptiedGroupWorktrees.has(wt))
    )
    assign(
      'activeGroupIdByWorktree',
      filterRecord(session.activeGroupIdByWorktree, (wt) => emptiedGroupWorktrees.has(wt))
    )
  }

  if (session.activeTabIdByWorktree && leakedTabIds.size > 0) {
    let changed = false
    const filtered: NonNullable<WorkspaceSessionState['activeTabIdByWorktree']> = {}
    for (const [worktreeId, tabId] of Object.entries(session.activeTabIdByWorktree)) {
      if (tabId && leakedTabIds.has(tabId)) {
        changed = true
        const fallback = remainingFirstTabByWorktree.get(worktreeId)
        if (fallback) {
          filtered[worktreeId] = fallback
        }
      } else {
        filtered[worktreeId] = tabId
      }
    }
    if (changed) {
      next.activeTabIdByWorktree = filtered
    }
  }

  const isLeakedTab = (tabId: string): boolean => leakedTabIds.has(tabId)
  const isLeakedPane = (paneKey: string): boolean => {
    const tabId = paneKeyTabId(paneKey)
    return tabId !== null && leakedTabIds.has(tabId)
  }

  assign(
    'terminalLayoutsByTabId',
    filterRecord(
      session.terminalLayoutsByTabId,
      (tabId, layout) => isLeakedTab(tabId) || layoutHasTeammateViewPty(layout)
    )
  )
  if (leakedTabIds.size > 0) {
    assign(
      'localOnlyScrollbackByTabId',
      filterRecord(session.localOnlyScrollbackByTabId, isLeakedTab)
    )
    assign('remoteSessionIdsByTabId', filterRecord(session.remoteSessionIdsByTabId, isLeakedTab))
    assign(
      'closedTerminalTabTombstonesByTabId',
      filterRecord(session.closedTerminalTabTombstonesByTabId, isLeakedTab)
    )
    assign(
      'terminalPtyIncarnationsByPaneKey',
      filterRecord(session.terminalPtyIncarnationsByPaneKey, isLeakedPane)
    )
  }
  assign(
    'sleepingAgentSessionsByPaneKey',
    filterRecord(session.sleepingAgentSessionsByPaneKey, isLeakedPane)
  )
  assign(
    'terminalSurfaceTombstonesByPaneKey',
    filterRecord(
      session.terminalSurfaceTombstonesByPaneKey,
      (paneKey, entry) =>
        isLeakedPane(paneKey) || isLeakedTab(entry.parentTabId) || isTeammateViewPtyId(entry.ptyId)
    )
  )
  assign(
    'closedTerminalPanesByPaneKey',
    filterRecord(
      session.closedTerminalPanesByPaneKey,
      (paneKey, entry) => isLeakedPane(paneKey) || isTeammateViewPtyId(entry.ptyId)
    )
  )
  assign(
    'openFilesByWorktree',
    filterWorktreeArrays(
      session.openFilesByWorktree,
      (file) => !isTeammateViewOwner(file.runtimeEnvironmentId)
    )
  )
  assign(
    'lastVisitedAtByWorktreeId',
    filterRecord(session.lastVisitedAtByWorktreeId, isTeammateViewVisitKey)
  )

  return Object.keys(next).length > 0 ? { ...session, ...next } : session
}

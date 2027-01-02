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

const NO_TAB_IDS: ReadonlySet<string> = new Set()

/** Whether a session's active focus names a teammate view (by person key or teammate-view host id). */
export function hasTeammateViewFocus(session: Partial<WorkspaceSessionState> | undefined): boolean {
  return (
    isPersonWorkspaceKey(session?.activeWorktreeId) ||
    isPersonWorkspaceKey(session?.activeWorkspaceKey) ||
    isTeammateViewHostId(session?.activeWorkspaceExecutionHostId)
  )
}

/** O(1) check for teammate-view global focus, doc history, close-intent, or active-tab entries. */
export function hasTeammateViewGlobalPatchEntries(
  session: {
    activeWorktreeId?: string | null
    activeWorkspaceKey?: string | null
    activeWorkspaceExecutionHostId?: string | null
  },
  patch: Partial<WorkspaceSessionState>,
  activeWorktreeTerminalTabs: readonly { id: string; ptyId?: string | null }[] | undefined
): boolean {
  if (
    isPersonWorkspaceKey(session.activeWorktreeId) ||
    isPersonWorkspaceKey(session.activeWorkspaceKey) ||
    isTeammateViewHostId(session.activeWorkspaceExecutionHostId)
  ) {
    return true
  }
  if (
    patch.activeTabId &&
    activeWorktreeTerminalTabs?.some((tab) => isTeammateViewPtyId(tab.ptyId))
  ) {
    return true
  }
  if (
    patch.workspaceDocHistory?.some((entry) => isPersonWorkspaceKey(entry.docLocation.worktreeId))
  ) {
    return true
  }
  if (
    patch.clientHostedBrowserCloseIntentsByEnvironment &&
    Object.keys(patch.clientHostedBrowserCloseIntentsByEnvironment).some(isTeammateViewOwner)
  ) {
    return true
  }
  if (
    patch.pairedTerminalTabCloseIntentsByEnvironment &&
    Object.keys(patch.pairedTerminalTabCloseIntentsByEnvironment).some(isTeammateViewOwner)
  ) {
    return true
  }
  return false
}

/** Whether a `lastVisitedAtByWorktreeId` key names a teammate view (person key or host-qualified view). */
export function isTeammateViewVisitKey(key: string): boolean {
  if (isPersonWorkspaceKey(normalizeWorkspaceSessionKeyToWorkspaceId(key))) {
    return true
  }
  return isWorktreeHostIdentity(key) && isTeammateViewHostId(key.slice(0, key.indexOf('|')))
}

function layoutHasTeammateViewPty(
  layout: { ptyIdsByLeafId?: Record<string, string> } | undefined
): boolean {
  return Boolean(
    layout?.ptyIdsByLeafId && Object.values(layout.ptyIdsByLeafId).some(isTeammateViewPtyId)
  )
}

function collectInto(
  session: Partial<WorkspaceSessionState> | undefined,
  ids: Set<string> | null
): Set<string> | null {
  if (!session) {
    return ids
  }
  const add = (id: string): void => {
    ;(ids ??= new Set()).add(id)
  }
  for (const tabs of Object.values(session.tabsByWorktree ?? {})) {
    for (const tab of tabs) {
      if (isTeammateViewPtyId(tab.ptyId)) {
        add(tab.id)
      }
    }
  }
  for (const [tabId, layout] of Object.entries(session.terminalLayoutsByTabId ?? {})) {
    if (layoutHasTeammateViewPty(layout)) {
      add(tabId)
    }
  }
  for (const tabs of Object.values(session.unifiedTabs ?? {})) {
    for (const tab of tabs) {
      if (isTeammateViewHostId(tab.executionHostId) || ids?.has(tab.id) || ids?.has(tab.entityId)) {
        add(tab.id)
        if (tab.contentType === 'terminal') {
          add(tab.entityId)
        }
      }
    }
  }
  return ids
}

/** Tab ids in `session` (and optional `stored` baseline) backed by a teammate-view PTY or host id. */
export function collectTeammateViewTabIds(
  session: Partial<WorkspaceSessionState> | undefined,
  stored?: Partial<WorkspaceSessionState>
): ReadonlySet<string> {
  return collectInto(session, collectInto(stored, null)) ?? NO_TAB_IDS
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
 * Strips tabs backed by `remote:teammate-view...` PTYs (and their unified tabs, groups, active-tab
 * pointers, and layouts). Returns `session` unchanged without allocating when `leakedTabIds` is empty.
 */
export function stripTeammateViewSessionTabs<T extends Partial<WorkspaceSessionState>>(
  session: T,
  leakedTabIds: ReadonlySet<string>
): T {
  if (leakedTabIds.size === 0) {
    return session
  }
  const next: Partial<WorkspaceSessionState> = {}
  const remainingFirstTabByWorktree = new Map<string, string | null>()

  const tabsByWorktree = filterWorktreeArrays(
    session.tabsByWorktree,
    (tab) => !leakedTabIds.has(tab.id) && !isTeammateViewPtyId(tab.ptyId),
    (worktreeId, kept) => remainingFirstTabByWorktree.set(worktreeId, kept[0]?.id ?? null)
  )
  if (tabsByWorktree !== session.tabsByWorktree) {
    next.tabsByWorktree = tabsByWorktree
  }

  const unifiedTabs = filterWorktreeArrays(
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
  if (unifiedTabs !== session.unifiedTabs) {
    next.unifiedTabs = unifiedTabs
  }

  if (session.tabGroups) {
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
        if (nextGroups.some((group) => group.tabOrder.length > 0)) {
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

  if (session.activeTabIdByWorktree) {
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

  if (
    session.terminalLayoutsByTabId &&
    Object.entries(session.terminalLayoutsByTabId).some(
      ([tabId, layout]) => leakedTabIds.has(tabId) || layoutHasTeammateViewPty(layout)
    )
  ) {
    next.terminalLayoutsByTabId = Object.fromEntries(
      Object.entries(session.terminalLayoutsByTabId).filter(
        ([tabId, layout]) => !leakedTabIds.has(tabId) && !layoutHasTeammateViewPty(layout)
      )
    )
  }

  return Object.keys(next).length > 0 ? { ...session, ...next } : session
}

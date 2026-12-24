// Reload a few workspaces with the unchanged Loader over a slice of their partition. The Loader ties workspaces only through shared rows, pane ids, terminals and worktree ids; a slice holding every workspace that shares one of those loads them as the whole partition would.

import type { WorkspaceSessionState } from '../../workspace-session/workspace-session-state-types'
import { getRepoIdFromWorktreeId } from '../../worktree/id'
import type { TerminalPaneLayoutNode } from '../terminal-tab-types'
import { collectLayoutLeafIdsInOrder } from '../terminal-topology/terminal-pane-tree'
import { paneKeyOf, type WorkspaceLayout } from '../workspace-layout-model'
import { CARRIED_SESSION_FIELDS, FACT_SESSION_FIELDS } from './workspace-layout-beside'
import { setSafeProp } from './stored-record-fields'
import { resolveWorktreeId } from './workspace-layout-load-records'

/** The workspace-keyed maps, in the order that sets partition order (workspaceKeys). */
export const WORKSPACE_FIELDS = [
  'tabsByWorktree',
  'unifiedTabs',
  'tabGroups',
  'tabGroupLayouts',
  'openFilesByWorktree',
  'browserTabsByWorktree'
] as const satisfies readonly (keyof WorkspaceSessionState)[]

/** Workspace-keyed view and record maps never read during loading; sliced to avoid cloning the whole partition. */
const WORKSPACE_AUX_FIELDS = [
  'activeFileIdByWorktree',
  'activeBrowserTabIdByWorktree',
  'activeTabTypeByWorktree',
  'lastVisitedAtByWorktreeId',
  'defaultTerminalTabsAppliedByWorktreeId',
  'clientHostedBrowserPagesByWorktree'
] as const satisfies readonly (keyof WorkspaceSessionState)[]

/** Which workspace-keyed maps hold the key; a change can move it in partition order. */
export function workspaceMembership(session: WorkspaceSessionState, key: string): number {
  let mask = 0
  WORKSPACE_FIELDS.forEach((field, bit) => {
    const map = session[field]
    if (map && Object.hasOwn(map, key)) {
      mask |= 1 << bit
    }
  })
  return mask
}

export type StoredShareRefs = { refs: Set<string>; worktreeId: string }

export const rowShareRef = (rowId: string): string => `row:${rowId}`
export const leafShareRef = (leafId: string): string => `leaf:${leafId}`
export const worktreeShareRef = (worktreeId: string): string => `worktree:${worktreeId}`

/**
 * Refs the Loader's cross-workspace passes compare: rows (terminal homes), pane ids (reminting), terminals
 * (duplicate unbinding) and the resolved worktree id (closed tabs). Null for a row saved before pane
 * layouts: its pane id comes from partition-wide records.
 */
export function storedShareRefs(
  session: WorkspaceSessionState,
  key: string
): StoredShareRefs | null {
  const worktreeId = resolveWorktreeId({ session, key })
  const refs = new Set([worktreeShareRef(worktreeId)])
  for (const row of session.tabsByWorktree?.[key] ?? []) {
    const layout = session.terminalLayoutsByTabId?.[row.id]
    if (!layout) {
      return null
    }
    refs.add(rowShareRef(row.id))
    if (row.ptyId) {
      refs.add(`pty:${row.ptyId}`)
    }
    const remoteSessionId = session.remoteSessionIdsByTabId?.[row.id]
    if (remoteSessionId) {
      refs.add(`pty:${remoteSessionId}`)
    }
    addPaneRefs(refs, layout.root)
    for (const ptyId of Object.values(layout.ptyIdsByLeafId ?? {})) {
      if (ptyId) {
        refs.add(`pty:${ptyId}`)
      }
    }
  }
  return { refs, worktreeId }
}

/** Refs for a workspace holding a legacy row without a pane layout, so untouched peers stay incremental. */
export function legacyStoredShareRefs(
  session: WorkspaceSessionState,
  key: string
): StoredShareRefs {
  const worktreeId = resolveWorktreeId({ session, key })
  const refs = new Set([worktreeShareRef(worktreeId)])
  for (const row of session.tabsByWorktree?.[key] ?? []) {
    refs.add(rowShareRef(row.id))
    if (row.ptyId) {
      refs.add(`pty:${row.ptyId}`)
    }
    const remoteSessionId = session.remoteSessionIdsByTabId?.[row.id]
    if (remoteSessionId) {
      refs.add(`pty:${remoteSessionId}`)
    }
    const layout = session.terminalLayoutsByTabId?.[row.id]
    if (layout) {
      addPaneRefs(refs, layout.root)
      for (const ptyId of Object.values(layout.ptyIdsByLeafId ?? {})) {
        if (ptyId) {
          refs.add(`pty:${ptyId}`)
        }
      }
    }
  }
  return { refs, worktreeId }
}

function addPaneRefs(refs: Set<string>, root: TerminalPaneLayoutNode | null | undefined): void {
  if (root?.type === 'leaf') {
    refs.add(leafShareRef(root.leafId))
  } else if (root) {
    for (const leafId of collectLayoutLeafIdsInOrder(root)) {
      refs.add(leafShareRef(leafId))
    }
  }
}

/** Include newly minted panes in the fresh set for this load, before publishing it to the index. */
export function addLoadedShareRefs(workspace: WorkspaceLayout, refs: Set<string>): Set<string> {
  refs.add(worktreeShareRef(workspace.worktreeId))
  for (const tab of workspace.tabs) {
    if (tab.kind === 'terminal') {
      addPaneRefs(refs, tab.panes.root)
    }
  }
  return refs
}

/** Raw row and pane ids a share ref names, for clearing a reloaded workspace's beside entries. */
export function sharedRowOf(ref: string): string | null {
  return ref.startsWith('row:') ? ref.slice('row:'.length) : null
}

export function sharedLeafOf(ref: string): string | null {
  return ref.startsWith('leaf:') ? ref.slice('leaf:'.length) : null
}

function pick<T>(
  record: Record<string, T> | undefined,
  keys: Iterable<string>
): Record<string, T> | undefined {
  if (!record) {
    return undefined
  }
  const picked: Record<string, T> = {}
  for (const key of keys) {
    if (Object.hasOwn(record, key)) {
      setSafeProp(picked, key, record[key]!)
    }
  }
  return picked
}

/**
 * The keys' own entries (keys in partition order) and the records their rows, panes and worktree ids name.
 * Partition-wide maps the Loader does not read across workspaces are sliced or omitted (forRead) so cloning
 * stays proportional to the slice. Callers rule out legacy surface tombstones.
 */
export function sliceWorkspaceSession(
  session: WorkspaceSessionState,
  keys: readonly string[],
  worktreeIds: ReadonlySet<string>,
  options?: { forRead?: boolean }
): WorkspaceSessionState {
  const forRead = options?.forRead === true
  const slice: WorkspaceSessionState = { ...session }
  for (const field of [...CARRIED_SESSION_FIELDS, ...FACT_SESSION_FIELDS]) {
    delete slice[field]
  }
  delete slice.markdownFrontmatterVisible
  for (const field of WORKSPACE_FIELDS) {
    const picked = pick<unknown>(session[field], keys)
    if (picked) {
      Object.assign(slice, { [field]: picked })
    }
  }
  const activeGroups = pick(session.activeGroupIdByWorktree, keys)
  if (activeGroups) {
    slice.activeGroupIdByWorktree = activeGroups
  }
  if (forRead) {
    for (const field of WORKSPACE_AUX_FIELDS) {
      delete slice[field]
    }
    delete slice.activeTabIdByWorktree
    delete slice.terminalTopologyRevisionByRepoId
    delete slice.closedTerminalPanesByPaneKey
  } else {
    for (const field of WORKSPACE_AUX_FIELDS) {
      const picked = pick<unknown>(session[field], keys)
      if (picked) {
        Object.assign(slice, { [field]: picked })
      }
    }
    // Main-owned commands never write activeTabIdByWorktree; window-owned rewriteSliceRecords may follow subsumed rows across workspaces.

    const activeTabs = pick(session.activeTabIdByWorktree, keys)
    if (activeTabs) {
      slice.activeTabIdByWorktree = activeTabs
    }

    if (session.terminalTopologyRevisionByRepoId) {
      const repoIds = new Set([...worktreeIds].map(getRepoIdFromWorktreeId))
      const revisions = pick(session.terminalTopologyRevisionByRepoId, repoIds)
      if (revisions) {
        slice.terminalTopologyRevisionByRepoId = revisions
      }
    }
  }
  const rowIds: string[] = []
  const paneKeys: string[] = []
  for (const key of keys) {
    for (const row of session.tabsByWorktree?.[key] ?? []) {
      rowIds.push(row.id)
      const layout = session.terminalLayoutsByTabId?.[row.id]
      for (const leafId of collectLayoutLeafIdsInOrder(layout?.root ?? null)) {
        paneKeys.push(paneKeyOf(row.id, leafId))
      }
    }
  }
  slice.terminalLayoutsByTabId = pick(session.terminalLayoutsByTabId, rowIds) ?? {}
  // Read per row to resolve which rows a tab-bar terminal subsumes.
  const remoteSessions = pick(session.remoteSessionIdsByTabId, rowIds)
  if (remoteSessions) {
    slice.remoteSessionIdsByTabId = remoteSessions
  }
  const sleeping = pick(session.sleepingAgentSessionsByPaneKey, paneKeys)
  const incarnations = pick(session.terminalPtyIncarnationsByPaneKey, paneKeys)
  const closed = session.closedTerminalTabTombstonesByTabId
  if (sleeping) {
    slice.sleepingAgentSessionsByPaneKey = sleeping
  }
  if (incarnations) {
    slice.terminalPtyIncarnationsByPaneKey = incarnations
  }
  if (closed) {
    // Capped per partition (MAX_CLOSED_TERMINAL_TAB_TOMBSTONES), so this stays small.
    slice.closedTerminalTabTombstonesByTabId = pick(
      closed,
      Object.keys(closed).filter((tabId) => worktreeIds.has(closed[tabId]!.worktreeId))
    )
  }
  delete slice.terminalSurfaceTombstonesByPaneKey
  return slice
}

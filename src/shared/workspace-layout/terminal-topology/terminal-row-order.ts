import type { WorkspaceSessionState } from '../../workspace-session/workspace-session-state-types'

const orderedByTabs = new WeakMap<
  WorkspaceSessionState['tabsByWorktree'],
  {
    tabGroups: WorkspaceSessionState['tabGroups']
    unifiedTabs: WorkspaceSessionState['unifiedTabs']
  }
>()

/** Group tab orders are authoritative; unlisted rows retain order afterwards. Return the same session when already ordered. `reordered` collects the workspaces it reordered. */
export function orderTerminalRowsByTabGroups(
  session: WorkspaceSessionState,
  reordered?: Set<string>,
  prior?: WorkspaceSessionState
): WorkspaceSessionState {
  const priorOrdered = prior?.tabsByWorktree ? orderedByTabs.get(prior.tabsByWorktree) : undefined
  const canDiffPrior =
    prior !== undefined &&
    priorOrdered !== undefined &&
    priorOrdered.tabGroups === prior.tabGroups &&
    priorOrdered.unifiedTabs === prior.unifiedTabs
  if (
    canDiffPrior &&
    session.tabsByWorktree === prior.tabsByWorktree &&
    session.tabGroups === prior.tabGroups &&
    session.unifiedTabs === prior.unifiedTabs
  ) {
    return session
  }
  let tabsByWorktree: WorkspaceSessionState['tabsByWorktree'] | null = null
  for (const [worktreeId, rows] of Object.entries(session.tabsByWorktree ?? {})) {
    const groups = session.tabGroups?.[worktreeId]
    if (!groups?.length || rows.length < 2) {
      continue
    }
    if (
      canDiffPrior &&
      rows === prior.tabsByWorktree?.[worktreeId] &&
      groups === prior.tabGroups?.[worktreeId] &&
      session.unifiedTabs?.[worktreeId] === prior.unifiedTabs?.[worktreeId]
    ) {
      continue
    }
    const rowIdByTabId = new Map(
      (session.unifiedTabs?.[worktreeId] ?? [])
        .filter((tab) => tab.contentType === 'terminal')
        .map((tab) => [tab.id, tab.entityId ?? tab.id])
    )
    const rowIds = new Set(rows.map((row) => row.id))
    const position = new Map<string, number>()
    for (const tabId of groups.flatMap((group) => group.tabOrder)) {
      // A headless host saves rows but no tab bar; its group moves list the row ids directly.
      const rowId = rowIdByTabId.get(tabId) ?? (rowIds.has(tabId) ? tabId : undefined)
      if (rowId && !position.has(rowId)) {
        position.set(rowId, position.size)
      }
    }
    const ordered = rows
      .map((row, index) => ({ row, rank: position.get(row.id) ?? position.size + index }))
      .sort((left, right) => left.rank - right.rank)
      .map(({ row }, sortOrder) => (row.sortOrder === sortOrder ? row : { ...row, sortOrder }))
    if (ordered.every((row, index) => row === rows[index])) {
      continue
    }
    tabsByWorktree ??= { ...session.tabsByWorktree }
    tabsByWorktree[worktreeId] = ordered
    reordered?.add(worktreeId)
  }
  const result = tabsByWorktree ? { ...session, tabsByWorktree } : session
  if (result.tabsByWorktree) {
    orderedByTabs.set(result.tabsByWorktree, {
      tabGroups: result.tabGroups,
      unifiedTabs: result.unifiedTabs
    })
  }
  return result
}

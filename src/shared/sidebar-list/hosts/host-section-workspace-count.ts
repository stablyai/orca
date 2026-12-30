import type { ExecutionHostId } from '../../execution-host/execution-host'
import { folderWorkspaceKey, parseWorkspaceKey } from '../../workspace/identity/workspace-scope'
import type { Row } from '../row-types'
import { isLineageRange } from '../worktree-lineage-range'
import type { SidebarOccurrencePlan } from './sidebar-row-host'

export function summarizeHostRows(
  rows: readonly Row[],
  collectHeaderKeys: boolean,
  hostId: ExecutionHostId,
  hostIdOf: SidebarOccurrencePlan['hostIdOf']
) {
  // Jump To needs the actual host copies, including headers placed by folder workspaces.
  const collapsedHeaderKeys: string[] | undefined = collectHeaderKeys ? [] : undefined
  // Collapsed groups have no item rows; count headers so populated projects do not show a zero host badge.
  let count = 0
  const seenWorktreeIds = new Set<string>()
  let pendingHeader: Extract<Row, { type: 'header' }> | null = null
  let pendingHeaderHadWorkspaces = false
  const flushHeader = (): void => {
    if (pendingHeader && !pendingHeaderHadWorkspaces) {
      if (pendingHeader.worktreeIds) {
        const headerWorktreeIds = new Set(pendingHeader.worktreeIds)
        for (const worktreeId of pendingHeader.worktreeIds) {
          if (!seenWorktreeIds.has(worktreeId)) {
            count += 1
            seenWorktreeIds.add(worktreeId)
          }
        }
        // Folder workspaces contribute to the header count but have no worktree id.
        count += Math.max(0, pendingHeader.count - headerWorktreeIds.size)
      } else {
        count += pendingHeader.count
      }
    }
    pendingHeader = null
    pendingHeaderHadWorkspaces = false
  }
  for (const row of rows) {
    if (row.type === 'header') {
      collapsedHeaderKeys?.push(row.key)
      // A nested header means its enclosing group is expanded, not collapsed.
      if (pendingHeader && (row.projectGroupDepth ?? 0) > (pendingHeader.projectGroupDepth ?? 0)) {
        pendingHeaderHadWorkspaces = true
      }
      flushHeader()
      pendingHeader = row
      continue
    }
    if (row.type === 'item' || row.type === 'folder-workspace') {
      const id = row.type === 'item' ? row.worktree.id : folderWorkspaceKey(row.folderWorkspace.id)
      if (!seenWorktreeIds.has(id)) {
        count += 1
        seenWorktreeIds.add(id)
      }
      // A collapsed parent hides its nested workspaces' rows, but the host still has them.
      const nested = row.lineageCollapsed ? row.lineageDescendantIdentities : undefined
      if (nested && isLineageRange(nested)) {
        const { tree, index } = nested
        for (const worktree of tree.worktrees.slice(index + 1, tree.ends[index])) {
          // A nested folder workspace is drawn under its own host, not its lineage root's.
          const drawnElsewhere =
            parseWorkspaceKey(worktree.id)?.type === 'folder' && hostIdOf(worktree) !== hostId
          if (!drawnElsewhere && !seenWorktreeIds.has(worktree.id)) {
            count += 1
            seenWorktreeIds.add(worktree.id)
          }
        }
      }
      pendingHeaderHadWorkspaces = pendingHeader !== null
    }
  }
  flushHeader()
  return collapsedHeaderKeys ? { count, collapsedHeaderKeys } : { count }
}

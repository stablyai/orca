import type { ExecutionHostId } from '../../execution-host/execution-host'
import { folderWorkspaceKey, parseWorkspaceKey } from '../../workspace/identity/workspace-scope'
import type { Row } from '../row-types'
import { isLineageRange } from '../worktree-lineage-range'
import type { SidebarOccurrencePlan } from './sidebar-row-host'

type HeaderRow = Extract<Row, { type: 'header' }>

export function summarizeHostRows(
  rows: readonly Row[],
  collectHeaderKeys: boolean,
  hostId: ExecutionHostId,
  hostIdOf: SidebarOccurrencePlan['hostIdOf']
) {
  // Jump To needs the actual host copies, including headers placed by folder workspaces.
  const collapsedHeaderKeys: string[] | undefined = collectHeaderKeys ? [] : undefined
  const seenWorktreeIds = new Set<string>()
  let countWithoutIds = 0
  let pendingHeader: HeaderRow | null = null
  let pendingHeaderHadWorkspaces = false
  // Collapsed groups have no item rows; count headers so populated projects do not show a zero host badge.
  const flushHeader = (): void => {
    if (pendingHeader && !pendingHeaderHadWorkspaces) {
      countWithoutIds += countCollapsedHeader(pendingHeader, seenWorktreeIds)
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
      seenWorktreeIds.add(
        row.type === 'item' ? row.worktree.id : folderWorkspaceKey(row.folderWorkspace.id)
      )
      // A collapsed parent hides its nested workspaces' rows, but the host still has them.
      const nested = row.lineageCollapsed ? row.lineageDescendantIdentities : undefined
      if (nested && isLineageRange(nested)) {
        const { tree, index } = nested
        for (const worktree of tree.worktrees.slice(index + 1, tree.ends[index])) {
          // A nested folder workspace is drawn under its own host, not its lineage root's.
          const drawnElsewhere =
            parseWorkspaceKey(worktree.id)?.type === 'folder' && hostIdOf(worktree) !== hostId
          if (!drawnElsewhere) {
            seenWorktreeIds.add(worktree.id)
          }
        }
      }
      pendingHeaderHadWorkspaces = pendingHeader !== null
    }
  }
  flushHeader()
  const count = seenWorktreeIds.size + countWithoutIds
  return collapsedHeaderKeys ? { count, collapsedHeaderKeys } : { count }
}

/** Adds a collapsed header's worktrees to `seen`; returns how many of its workspaces have no worktree id. */
function countCollapsedHeader(header: HeaderRow, seen: Set<string>): number {
  if (!header.worktreeIds) {
    return header.count
  }
  const worktreeIds = new Set(header.worktreeIds)
  for (const worktreeId of worktreeIds) {
    seen.add(worktreeId)
  }
  // Folder workspaces contribute to the header count but have no worktree id.
  return Math.max(0, header.count - worktreeIds.size)
}

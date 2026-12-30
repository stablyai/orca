import type { TerminalLayoutSnapshot, TerminalPaneLayoutNode } from '../terminal-tab-types'
import { collectLeafIds } from './terminal-pane-layout-tree'
import {
  collectTerminalLayoutPaneLeafIds,
  ensureLayoutLeaf,
  removeLayoutLeaves
} from './terminal-pane-tree'

function omitLeafRecords<T>(
  values: Record<string, T> | undefined,
  retiredLeafIds: ReadonlySet<string>
): Record<string, T> | undefined {
  if (!values) {
    return undefined
  }
  const retained = Object.fromEntries(
    Object.entries(values).filter(([leafId]) => !retiredLeafIds.has(leafId))
  )
  return Object.keys(retained).length > 0 ? retained : undefined
}

/** Drops panes and their per-leaf records; null when no pane remains. */
export function retireLeavesFromTerminalLayout(
  layout: TerminalLayoutSnapshot,
  retiredLeafIds: ReadonlySet<string>,
  equalize = false
): TerminalLayoutSnapshot | null {
  // Why: a pane bound outside the tree still runs a terminal; ending its tab with the last tree pane strands it.
  const root =
    removeLayoutLeaves(layout.root, retiredLeafIds, equalize) ??
    collectTerminalLayoutPaneLeafIds(layout)
      .filter((leafId) => !retiredLeafIds.has(leafId))
      .reduce<TerminalPaneLayoutNode | null>(ensureLayoutLeaf, null)
  if (!root) {
    return null
  }
  const retainedLeafIds = collectLeafIds(root)
  const retainedLeafIdSet = new Set(retainedLeafIds)
  const activeLeafId =
    layout.activeLeafId && retainedLeafIdSet.has(layout.activeLeafId)
      ? layout.activeLeafId
      : retainedLeafIds[0]!
  // A chat pane that retired takes its marker with it.
  const { chatLeafId, ...rest } = layout
  return {
    ...rest,
    ...(chatLeafId && retainedLeafIdSet.has(chatLeafId) ? { chatLeafId } : {}),
    root,
    activeLeafId,
    expandedLeafId:
      layout.expandedLeafId && retainedLeafIdSet.has(layout.expandedLeafId)
        ? layout.expandedLeafId
        : null,
    ptyIdsByLeafId: omitLeafRecords(layout.ptyIdsByLeafId, retiredLeafIds),
    ...(layout.movedPtyIdsByLeafId
      ? { movedPtyIdsByLeafId: omitLeafRecords(layout.movedPtyIdsByLeafId, retiredLeafIds) }
      : {}),
    buffersByLeafId: omitLeafRecords(layout.buffersByLeafId, retiredLeafIds),
    scrollbackRefsByLeafId: omitLeafRecords(layout.scrollbackRefsByLeafId, retiredLeafIds),
    titlesByLeafId: omitLeafRecords(layout.titlesByLeafId, retiredLeafIds)
  }
}

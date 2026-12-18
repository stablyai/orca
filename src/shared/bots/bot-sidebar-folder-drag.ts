// How a drag in the Bots list's flat rows (folder headers and the entries under them) reads.
import { botSidebarFolderIdOfRow } from './bot-sidebar-folders'

/** The row order a reorder drag ended in, from its per-row new indexes (rows not listed kept theirs relative). */
export function rowIdsAfterReorder(
  rowIds: readonly string[],
  newIndexById: ReadonlyMap<string, number>
): string[] {
  const next: (string | undefined)[] = Array.from({ length: rowIds.length }, () => undefined)
  for (const [id, index] of newIndexById) {
    if (index >= 0 && index < next.length && next[index] === undefined && rowIds.includes(id)) {
      next[index] = id
    }
  }
  const placed = new Set(next.filter((id): id is string => id !== undefined))
  const rest = rowIds.filter((id) => !placed.has(id))
  return next.map((id) => id ?? rest.shift()!).concat(rest)
}

/**
 * The folder a dragged entry would join if dropped at a slot of the rows without it: the nearest
 * header above the slot, else the first header (as a drop applies it). A dragged header joins none.
 */
export function botSidebarFolderDropTarget(
  rowIds: readonly string[],
  draggedRowId: string,
  siblingInsertIndex: number
): string | null {
  if (botSidebarFolderIdOfRow(draggedRowId) !== null) {
    return null
  }
  const siblings = rowIds.filter((id) => id !== draggedRowId)
  for (let index = Math.min(siblingInsertIndex, siblings.length) - 1; index >= 0; index -= 1) {
    const folderId = botSidebarFolderIdOfRow(siblings[index]!)
    if (folderId !== null) {
      return folderId
    }
  }
  for (const id of siblings) {
    const folderId = botSidebarFolderIdOfRow(id)
    if (folderId !== null) {
      return folderId
    }
  }
  return null
}

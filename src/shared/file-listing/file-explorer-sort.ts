import { compareFileNames } from './file-name-sort'

export const FILE_EXPLORER_SORT_BY_VALUES = ['name', 'modified', 'created', 'type'] as const
export type FileExplorerSortBy = (typeof FILE_EXPLORER_SORT_BY_VALUES)[number]

export const FILE_EXPLORER_SORT_DIRECTIONS = ['asc', 'desc'] as const
export type FileExplorerSortDirection = (typeof FILE_EXPLORER_SORT_DIRECTIONS)[number]

export type FileExplorerSortOrder = {
  by: FileExplorerSortBy
  direction: FileExplorerSortDirection
  foldersFirst: boolean
}

export const DEFAULT_FILE_EXPLORER_SORT_ORDER: FileExplorerSortOrder = {
  by: 'name',
  direction: 'asc',
  foldersFirst: true
}

export type SortableExplorerEntry = {
  name: string
  isDirectory: boolean
  mtimeMs?: number
  birthtimeMs?: number
}

export function isDefaultFileExplorerSortOrder(order: FileExplorerSortOrder): boolean {
  return (
    order.by === DEFAULT_FILE_EXPLORER_SORT_ORDER.by &&
    order.direction === DEFAULT_FILE_EXPLORER_SORT_ORDER.direction &&
    order.foldersFirst === DEFAULT_FILE_EXPLORER_SORT_ORDER.foldersFirst
  )
}

export function isTimeSortBy(by: FileExplorerSortBy): boolean {
  return by === 'modified' || by === 'created'
}

export function defaultDirectionForSortBy(by: FileExplorerSortBy): FileExplorerSortDirection {
  return isTimeSortBy(by) ? 'desc' : 'asc'
}

export function fileExplorerSortOrdersEqual(
  a: FileExplorerSortOrder,
  b: FileExplorerSortOrder
): boolean {
  return a.by === b.by && a.direction === b.direction && a.foldersFirst === b.foldersFirst
}

export function isFileExplorerSortBy(value: unknown): value is FileExplorerSortBy {
  return value === 'name' || value === 'modified' || value === 'created' || value === 'type'
}

export function isFileExplorerSortDirection(value: unknown): value is FileExplorerSortDirection {
  return value === 'asc' || value === 'desc'
}

export function sanitizeFileExplorerSortOrder(value: unknown): FileExplorerSortOrder {
  if (!value || typeof value !== 'object') {
    return DEFAULT_FILE_EXPLORER_SORT_ORDER
  }
  const rawBy = 'by' in value ? value.by : undefined
  const rawDirection = 'direction' in value ? value.direction : undefined
  const rawFoldersFirst = 'foldersFirst' in value ? value.foldersFirst : undefined
  const by: FileExplorerSortBy = isFileExplorerSortBy(rawBy)
    ? rawBy
    : DEFAULT_FILE_EXPLORER_SORT_ORDER.by
  const direction: FileExplorerSortDirection = isFileExplorerSortDirection(rawDirection)
    ? rawDirection
    : defaultDirectionForSortBy(by)
  const foldersFirst =
    typeof rawFoldersFirst === 'boolean'
      ? rawFoldersFirst
      : DEFAULT_FILE_EXPLORER_SORT_ORDER.foldersFirst
  return { by, direction, foldersFirst }
}

function entryExtension(entry: SortableExplorerEntry): string {
  if (entry.isDirectory) {
    return ''
  }
  const dot = entry.name.lastIndexOf('.')
  // Leading dotfiles like `.gitignore` have no extension.
  if (dot <= 0 || dot === entry.name.length - 1) {
    return ''
  }
  return entry.name.slice(dot + 1).toLowerCase()
}

function entryTimestamp(entry: SortableExplorerEntry, by: 'modified' | 'created'): number | null {
  if (by === 'created') {
    if (
      typeof entry.birthtimeMs === 'number' &&
      Number.isFinite(entry.birthtimeMs) &&
      entry.birthtimeMs > 0
    ) {
      return entry.birthtimeMs
    }
  }
  if (typeof entry.mtimeMs === 'number' && Number.isFinite(entry.mtimeMs)) {
    return entry.mtimeMs
  }
  return null
}

function compareOptionalTimestamp(
  aTime: number | null,
  bTime: number | null,
  dirSign: 1 | -1
): number {
  if (aTime === null && bTime === null) {
    return 0
  }
  // Entries without timestamps always trail entries with real timestamps regardless of direction.
  if (aTime === null) {
    return 1
  }
  if (bTime === null) {
    return -1
  }
  if (aTime !== bTime) {
    return (aTime - bTime) * dirSign
  }
  return 0
}

export function compareExplorerEntries(
  a: SortableExplorerEntry,
  b: SortableExplorerEntry,
  order: FileExplorerSortOrder
): number {
  if (order.foldersFirst && a.isDirectory !== b.isDirectory) {
    return a.isDirectory ? -1 : 1
  }
  const dirSign: 1 | -1 = order.direction === 'asc' ? 1 : -1
  switch (order.by) {
    case 'name':
      return compareFileNames(a.name, b.name) * dirSign
    case 'modified':
    case 'created': {
      const timeOrder = compareOptionalTimestamp(
        entryTimestamp(a, order.by),
        entryTimestamp(b, order.by),
        dirSign
      )
      return timeOrder !== 0 ? timeOrder : compareFileNames(a.name, b.name)
    }
    case 'type': {
      const extOrder = compareFileNames(entryExtension(a), entryExtension(b))
      if (extOrder !== 0) {
        return extOrder * dirSign
      }
      return compareFileNames(a.name, b.name) * dirSign
    }
  }
}

/** Returns `entries` untouched for the default order (already host-sorted) to avoid extra copies. */
export function sortExplorerEntries<T extends SortableExplorerEntry>(
  entries: readonly T[],
  order: FileExplorerSortOrder
): readonly T[] {
  if (entries.length <= 1 || isDefaultFileExplorerSortOrder(order)) {
    return entries
  }
  return [...entries].sort((a, b) => compareExplorerEntries(a, b, order))
}

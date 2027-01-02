import type { FilesystemPathFlavor } from '../file-access/filesystem-path-flavor'
import { foldSearchText } from '../locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../quick-open/quick-open-path-search'
import type { DirEntry } from './directory-entry'
import type { DirEntryCursor } from './file-dir-page'

export type HostDirectoryListing = {
  resolvedPath: string
  entries: DirEntry[]
  pathFlavor: FilesystemPathFlavor
  /** Only on a page: entries of the whole folder that match the request. */
  total?: number
  /** Only on a page; a reply without it lists every entry. */
  hasMore?: boolean
}

/** One page of a folder's listing, after `query` and `hideDotfiles` are applied. */
export type HostDirectoryPageRequest = {
  limit: number
  after?: DirEntryCursor
  query?: string
  hideDotfiles?: boolean
}

/** Shared, so that a host's filtered pages match what a client filters itself. */
export function filterHostBrowseEntries<T extends { name: string }>(
  entries: T[],
  filter: string,
  hideDotfiles = false
): T[] {
  const shown = hideDotfiles ? entries.filter((entry) => !entry.name.startsWith('.')) : entries
  const trimmed = filter.trim()
  if (!trimmed) {
    return shown
  }
  const query = toComposedSearchQuery(foldSearchText(trimmed))
  return shown.filter((entry) => includesComposedSearchText(foldSearchText(entry.name), query))
}

/** Host-mode Explorer clicks: classification only; external files open read-only as user-named files. */
export type HostBrowseEntryResolution = {
  kind: 'directory' | 'file' | 'unsupported'
  realPath: string
  /** Canonical path relative to the canonical workspace root, or null when outside it. */
  workspaceRelativePath: string | null
}

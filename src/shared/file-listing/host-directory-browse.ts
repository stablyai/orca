import type { FilesystemPathFlavor } from '../file-access/filesystem-path-flavor'
import type { DirEntry } from './directory-entry'
import type { DirEntryCursor } from './file-dir-page'

export type HostDirectoryListing = {
  resolvedPath: string
  entries: DirEntry[]
  pathFlavor: FilesystemPathFlavor
  /** Only on a paged reply: entries matching the request in the whole folder. */
  total?: number
  /** Only on a paged reply; hosts that predate paging omit it and list every entry. */
  hasMore?: boolean
}

/** One page of a folder after `query` and `hideDotfiles` are applied, in listing order. */
export type HostDirectoryPageRequest = {
  limit: number
  after?: DirEntryCursor
  query?: string
  hideDotfiles?: boolean
}

/** Host mode's filter, shared so a host's filtered pages match what the client filters itself. */
export function filterHostBrowseEntries<T extends { name: string }>(
  entries: T[],
  query: string,
  hideDotfiles: boolean
): T[] {
  const needle = query.trim().toLowerCase()
  if (!needle && !hideDotfiles) {
    return entries
  }
  return entries.filter(
    (entry) =>
      !(hideDotfiles && entry.name.startsWith('.')) &&
      (!needle || entry.name.toLowerCase().includes(needle))
  )
}

/** Host-mode Explorer clicks: classification only; external files open read-only as user-named files. */
export type HostBrowseEntryResolution = {
  kind: 'directory' | 'file' | 'unsupported'
  realPath: string
  /** Canonical path relative to the canonical workspace root, or null when outside it. */
  workspaceRelativePath: string | null
}

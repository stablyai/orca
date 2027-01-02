import {
  buildFolderStatusMap,
  buildStatusMap,
  getPathDecoration,
  ignoringPathCase
} from './git-path-decoration'
import type { GitFileStatus, GitStatusEntry, GitStatusResult } from './git-status-types'

const MAX_OPEN_INNER_REPOS = 10

type StatusEntry = Omit<GitStatusEntry, 'area'> & { area?: GitStatusEntry['area'] }

/** One submodule's or inner repo's own changes, by paths inside it. */
export type InnerRepoStatus<Entry = StatusEntry> = {
  entries: Entry[]
  ignoreCase: boolean
  files: Map<string, GitFileStatus>
  folders: Map<string, GitFileStatus | null>
}

/** By the repo's folder as Files lists it. */
export type InnerRepoStatuses = ReadonlyMap<string, InnerRepoStatus>

export function createInnerRepoStatus<Entry extends StatusEntry>({
  entries,
  ignoreCase = false
}: {
  entries: Entry[]
  ignoreCase?: boolean
}): InnerRepoStatus<Entry> {
  return {
    entries,
    ignoreCase,
    files: buildStatusMap(entries, ignoreCase),
    folders: buildFolderStatusMap(entries, ignoreCase)
  }
}

/** False when the read failed, or when Git answered for the repo around one without its .git. */
export function isInnerRepoAnswer({
  entries,
  readError
}: Pick<GitStatusResult, 'readError'> & { entries: readonly { path: string }[] }): boolean {
  return readError === undefined && !entries.some((entry) => entry.path.startsWith('../'))
}

/** The inner repos open in Files, each with what the workspace's own status says about it. */
export function openInnerRepos(
  entries: readonly StatusEntry[],
  ignoreCase: boolean,
  expanded: Iterable<string>,
  rowProjection: { getRowByPath: (path: string) => { relativePath: string } | null },
  displayRoot?: string | null
): ReadonlyMap<string, string> {
  const reported = new Map<string, string>()
  for (const { area, path, status, submodule } of entries) {
    // Git lists an untracked repo as its folder, and every other untracked file by name.
    if (submodule || (area === 'untracked' && path.endsWith('/'))) {
      const folder = path.replace(/\/$/, '')
      const row = JSON.stringify([area, status, submodule])
      reported.set(folder, `${reported.get(folder) ?? ''}${row}`)
    }
  }
  ignoringPathCase(reported, ignoreCase)
  const open = new Map<string, string>()
  // The folder Files is scoped to, and those above it, have no row.
  const rootFolders = displayRoot?.split('/') ?? []
  for (let depth = 1; depth <= rootFolders.length; depth += 1) {
    const folder = rootFolders.slice(0, depth).join('/')
    const row = getPathDecoration(reported, folder)
    if (row) {
      open.set(folder, row)
    }
  }
  for (const directory of reported.size > 0 ? expanded : []) {
    // A closed folder above leaves it expanded but without a row.
    const relativePath = rowProjection.getRowByPath(directory)?.relativePath
    const row = relativePath ? getPathDecoration(reported, relativePath) : null
    if (relativePath && row) {
      open.set(relativePath, row)
      if (open.size === MAX_OPEN_INNER_REPOS) {
        break
      }
    }
  }
  return open
}

export function innerRepoNodeStatus(
  statuses: InnerRepoStatuses,
  { isDirectory, relativePath }: { isDirectory: boolean; relativePath: string }
): GitFileStatus | null {
  for (const [path, { files, folders }] of statuses) {
    if (relativePath.startsWith(`${path}/`)) {
      return getPathDecoration(isDirectory ? folders : files, relativePath.slice(path.length + 1))
    }
  }
  return null
}

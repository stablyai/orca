import {
  buildFolderStatusMap,
  buildStatusMap,
  getPathDecoration,
  ignoringPathCase
} from './git-path-decoration'
import type { GitFileStatus, GitStatusEntry, GitStatusResult } from './git-status-types'

const MAX_OPEN_INNER_REPOS = 10

type StatusEntry = Pick<GitStatusEntry, 'path' | 'status' | 'submodule'> & {
  area?: GitStatusEntry['area']
}

/** One submodule's or inner repo's own changes, by paths inside it. */
export type InnerRepoStatus = {
  files: ReadonlyMap<string, GitFileStatus>
  folders: ReadonlyMap<string, GitFileStatus | null>
}

/** By the repo's folder as Files lists it. */
export type InnerRepoStatuses = ReadonlyMap<string, InnerRepoStatus>

export function createInnerRepoStatus(
  entries: readonly StatusEntry[],
  ignoreCase = false
): InnerRepoStatus {
  return {
    files: buildStatusMap(entries, ignoreCase),
    folders: buildFolderStatusMap(entries, ignoreCase)
  }
}

/** Whether the inner repo itself answered. Without its .git, Git answers for the repo around it. */
export function isInnerRepoAnswer({
  entries,
  readError
}: {
  entries: readonly Pick<StatusEntry, 'path'>[]
  readError?: GitStatusResult['readError']
}): boolean {
  return readError === undefined && !entries.some((entry) => entry.path.startsWith('../'))
}

/**
 * The inner repos open in Files, each with what the workspace's own status says about it.
 * `shownPath` gives an open folder's path in the workspace, or nothing while a closed one hides it.
 */
export function openInnerRepos(
  entries: readonly StatusEntry[],
  ignoreCase: boolean,
  expanded: Iterable<string>,
  shownPath: (folder: string) => string | undefined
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
  for (const folder of reported.size > 0 ? expanded : []) {
    const path = shownPath(folder)
    const row = path ? getPathDecoration(reported, path) : null
    if (path && row) {
      open.set(path, row)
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

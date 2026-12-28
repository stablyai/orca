/** Folders inside a distro that moved to a Windows drive: what each saved spelling of them becomes. */
import { normalizeRuntimePathForComparison } from '../file-access/cross-platform-path'
import { parseWslUncPath } from '../file-access/wsl-paths'

export type MovedFolder = {
  /** The old folder as the distro names it. */
  from: string
  /** The new folder, `C:\…`, and as the distro names it (`/mnt/c/…`). */
  to: string
  toInDistro: string
  /** Set for a folder workspace's own folder: its id names no path, so no re-keyed id finds it. */
  folderWorkspaceId?: string
}

export type MovedFolders = {
  distro: string
  moved: readonly MovedFolder[]
  /** Worktrees left where they are, as the distro names them: one inside a moved folder keeps its paths. */
  stayed: readonly string[]
}

/**
 * Null for a path outside the folders, and for a Linux path: an SSH project may have the same one.
 * Linux names are case-sensitive, and so is the match.
 */
export function movedFolderPath(value: string, folders: MovedFolders): string | null {
  // Some stores key by the comparison form, which folds both UNC spellings into this.
  const comparison = /^\/\/wsl\/([^/]+)(\/[\s\S]*)$/.exec(value)
  if (comparison) {
    const at = placeIn(folders, comparison[1], comparison[2])
    return at && normalizeRuntimePathForComparison(windowsPath(at.folder.to, at.tail))
  }
  const share = parseWslUncPath(value)
  const at = share && placeIn(folders, share.distro, share.linuxPath)
  return at && windowsPath(at.folder.to, at.tail)
}

/** The path in a worktree's id: only a worktree that moved gets another, never one inside it. */
export function movedWorktreePath(value: string, folders: MovedFolders): string | null {
  const share = parseWslUncPath(value)
  const at = share && placeIn(folders, share.distro, share.linuxPath)
  return at && /^\/*$/.test(at.tail) ? at.folder.to : null
}

/** The same for a `file:` URL of the distro's share, keeping the encoding inside the folder. */
export function movedFolderUrl(value: string, folders: MovedFolders): string | null {
  const match = /^file:\/\/wsl(?:\.localhost|\$)\/([^/?#]+)(\/[^?#]*)([?#].*)?$/i.exec(value)
  if (!match) {
    return null
  }
  const [, distro, encoded, extra = ''] = match
  const at = placeIn(folders, decoded(distro), decoded(encoded))
  if (!at) {
    return null
  }
  const inside = encoded.split('/').slice(at.folder.from.split('/').length)
  const target = encodeURI(at.folder.to.replace(/\\/g, '/')).replace(/[?#]/g, encodeURIComponent)
  return `file:///${[target, ...inside].join('/')}${extra}`
}

/**
 * Where a Linux path known to be this distro's went, such as a terminal's folder. As `C:\…`: only for
 * a drive path does a terminal check that the distro shows the drive there.
 */
export function movedDistroFolder(value: string, folders: MovedFolders): string | null {
  const at = placeIn(folders, folders.distro, value)
  return at && windowsPath(at.folder.to, at.tail)
}

/** The same as the distro names it. */
export function movedFolderInDistro(value: string, folders: MovedFolders): string | null {
  const at = placeIn(folders, folders.distro, value)
  return at && `${at.folder.toInDistro}${at.tail}`
}

/** The moved folder that holds the path, unless a worktree inside it that stayed does. */
function placeIn(
  folders: MovedFolders,
  distro: string,
  linuxPath: string
): { folder: MovedFolder; tail: string } | null {
  if (distro.toLowerCase() !== folders.distro.toLowerCase()) {
    return null
  }
  const holds = (folder: string): boolean =>
    linuxPath === folder || linuxPath.startsWith(`${folder}/`)
  const [folder] = folders.moved
    .filter(({ from }) => holds(from))
    .toSorted((a, b) => b.from.length - a.from.length)
  if (!folder || folders.stayed.some((path) => holds(path) && path.length > folder.from.length)) {
    return null
  }
  return { folder, tail: linuxPath.slice(folder.from.length) }
}

const windowsPath = (folder: string, tail: string): string =>
  `${folder}${tail.replace(/\/+$/, '').replace(/\//g, '\\')}`

function decoded(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

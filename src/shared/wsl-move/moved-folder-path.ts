/** A folder inside a distro that moved to a Windows drive: what each saved spelling of it becomes. */
import { normalizeRuntimePathForComparison } from '../file-access/cross-platform-path'
import { wslUncPathToLinux } from '../file-access/wsl-paths'

export type MovedFolder = {
  distro: string
  /** The old folder as the distro names it. */
  from: string
  /** The new folder, `C:\…`, and as the distro names it (`/mnt/c/…`). */
  to: string
  toInDistro: string
}

/**
 * Null for a path outside the folder, and for a Linux path: an SSH project may have the same one.
 * Linux names are case-sensitive, and so is the match.
 */
export function movedFolderPath(value: string, folder: MovedFolder): string | null {
  // Some stores key by the comparison form, which folds both UNC spellings into this.
  const comparison = /^\/\/wsl\/([^/]+)(\/[\s\S]*)$/.exec(value)
  if (comparison) {
    const tail =
      comparison[1] === folder.distro.toLowerCase() ? tailInside(comparison[2], folder.from) : null
    return tail === null ? null : normalizeRuntimePathForComparison(windowsPath(folder.to, tail))
  }
  const linux = wslUncPathToLinux(value, folder.distro)
  const tail = linux === null ? null : tailInside(linux, folder.from)
  return tail === null ? null : windowsPath(folder.to, tail)
}

/** The same for a `file:` URL of the distro's share, keeping the encoding inside the folder. */
export function movedFolderUrl(value: string, folder: MovedFolder): string | null {
  const match = /^file:\/\/wsl(?:\.localhost|\$)\/([^/?#]+)(\/[^?#]*)([?#].*)?$/i.exec(value)
  if (!match) {
    return null
  }
  const [, distro, encoded, extra = ''] = match
  if (
    decoded(distro).toLowerCase() !== folder.distro.toLowerCase() ||
    tailInside(decoded(encoded), folder.from) === null
  ) {
    return null
  }
  const inside = encoded.split('/').slice(folder.from.split('/').length)
  const target = encodeURI(folder.to.replace(/\\/g, '/')).replace(/[?#]/g, encodeURIComponent)
  return `file:///${[target, ...inside].join('/')}${extra}`
}

/** A Linux path known to be this distro's, such as a terminal's folder. */
export function movedFolderInDistro(value: string, folder: MovedFolder): string | null {
  const tail = tailInside(value, folder.from)
  return tail === null ? null : `${folder.toInDistro}${tail}`
}

function tailInside(linuxPath: string, folder: string): string | null {
  if (linuxPath === folder) {
    return ''
  }
  return linuxPath.startsWith(`${folder}/`) ? linuxPath.slice(folder.length) : null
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

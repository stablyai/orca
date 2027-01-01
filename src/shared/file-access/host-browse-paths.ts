type BrowsePathParts =
  | { kind: 'posix'; segments: string[] }
  | { kind: 'drive'; driveRoot: string; segments: string[] }

// Bare `M:` is a root here because forwarding it would be drive-relative.
const DRIVE_ANCHOR_RE = /^[A-Za-z]:([\\/]|$)/

export function isDrivePath(p: string): boolean {
  return DRIVE_ANCHOR_RE.test(p)
}

function isDriveRoot(p: string): boolean {
  return /^[A-Za-z]:[\\/]?$/.test(p)
}

export function driveRootOf(p: string): string {
  return `${p[0].toUpperCase()}:\\`
}

export function splitBrowsePath(
  p: string,
  pathFlavor: FilesystemPathFlavor = 'posix'
): BrowsePathParts {
  if (pathFlavor === 'win32' && isDrivePath(p)) {
    return {
      kind: 'drive',
      driveRoot: driveRootOf(p),
      segments: p.slice(2).split(/[\\/]/).filter(Boolean)
    }
  }
  if (pathFlavor === 'win32') {
    const unc = splitUncBrowsePath(p)
    if (unc) {
      return unc
    }
  }
  return { kind: 'posix', segments: p.split('/').filter(Boolean) }
}

// Backslash targets the remote Windows host regardless of the client's platform.
function joinDrivePath(base: string, name: string): string {
  return `${base.replace(/[\\/]+$/, '')}\\${name}`
}

// Up from a drive root returns to the host drive list.
function parentOfDrivePath(p: string): string {
  if (isDriveRoot(p)) {
    return '/'
  }
  const parts = splitBrowsePath(p, 'win32')
  if (parts.kind !== 'drive') {
    return p
  }
  const parentSegments = parts.segments.slice(0, -1)
  return parentSegments.length === 0
    ? parts.driveRoot
    : `${parts.driveRoot}${parentSegments.join('\\')}`
}

export function driveBreadcrumbPath(
  driveRoot: string,
  segments: string[],
  endIndex: number
): string {
  const kept = segments.slice(0, endIndex + 1)
  return kept.length === 0 ? driveRoot : `${driveRoot}${kept.join('\\')}`
}
// Paths on the host a browser lists, spelled as that host spells them (desktop's server browser, the phone's).
import type { FilesystemPathFlavor } from './filesystem-path-flavor'

export function joinHostBrowsePath(
  resolvedPath: string,
  name: string,
  pathFlavor: FilesystemPathFlavor = 'posix'
): string {
  // Drive rows in a Windows host-root listing are already absolute (`M:\`).
  if (pathFlavor === 'win32' && resolvedPath === '/' && isDrivePath(name)) {
    return driveRootOf(name)
  }
  if (pathFlavor === 'win32' && isDrivePath(resolvedPath)) {
    return joinDrivePath(resolvedPath, name)
  }
  if (pathFlavor === 'win32' && isUncBrowsePath(resolvedPath)) {
    const separator = resolvedPath.includes('\\') ? '\\' : '/'
    const normalizedPath = resolvedPath.replace(/[\\/]/g, separator)
    return `${normalizedPath.replace(/[\\/]+$/, '')}${separator}${name}`
  }
  return resolvedPath === '/' ? `/${name}` : `${resolvedPath}/${name}`
}

/** One spelling per folder for lookups: walking up writes a drive letter in upper case, a listing keeps the host's. */
export function hostBrowsePathKey(path: string, pathFlavor: FilesystemPathFlavor): string {
  const parts = splitBrowsePath(path, pathFlavor)
  return parts.kind === 'drive'
    ? driveBreadcrumbPath(parts.driveRoot, parts.segments, parts.segments.length)
    : path
}

/** A host trims the path it is asked to list; a final separator keeps a folder name's own trailing space. */
export function exactHostBrowsePath(path: string): string {
  return /\s$/.test(path) ? `${path}/` : path
}

export function parentHostBrowsePath(
  p: string,
  pathFlavor: FilesystemPathFlavor = 'posix'
): string {
  if (pathFlavor === 'win32' && isDrivePath(p)) {
    return parentOfDrivePath(p)
  }
  if (pathFlavor === 'win32') {
    const unc = splitUncBrowsePath(p)
    if (unc) {
      if (unc.segments.length === 0) {
        return '/'
      }
      const separator = unc.driveRoot.includes('\\') ? '\\' : '/'
      return `${unc.driveRoot}${unc.segments.slice(0, -1).join(separator)}`
    }
  }
  if (p === '/' || p === '') {
    return '/'
  }
  const parent = p.replace(/\/[^/]+\/?$/, '')
  return parent || '/'
}

export function isUncBrowsePath(p: string): boolean {
  return /^[\\/]{2}[^\\/]+[\\/]+[^\\/]+/.test(p)
}

function splitUncBrowsePath(
  p: string
): { kind: 'drive'; driveRoot: string; segments: string[] } | null {
  if (!isUncBrowsePath(p)) {
    return null
  }
  const parts = p.replaceAll('\\', '/').split('/').filter(Boolean)
  const separator = p.includes('\\') ? '\\' : '/'
  return {
    kind: 'drive',
    driveRoot: `${separator}${separator}${parts[0]}${separator}${parts[1]}${separator}`,
    segments: parts.slice(2)
  }
}

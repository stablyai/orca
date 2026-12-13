import {
  isWindowsAbsolutePathLike,
  msysDrivePathToWindows
} from '../file-access/cross-platform-path'
import { isWslUncPath } from '../file-access/wsl-paths'

export type NormalizedAbsolutePath = {
  normalized: string
  comparisonKey: string
  rootKind: 'posix' | 'windows' | 'unc'
}

export type WindowsDriveRelativePath = {
  driveLetter: string
  relativePath: string
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

/** Matches Windows drive-relative paths like `C:reports/a.txt` or bare `C:`. */
export function parseWindowsDriveRelativePath(pathValue: string): WindowsDriveRelativePath | null {
  if (
    pathValue.length < 2 ||
    pathValue.charCodeAt(1) !== 58 ||
    !isAsciiLetter(pathValue.charCodeAt(0))
  ) {
    return null
  }
  const afterColon = pathValue.charCodeAt(2)
  if (afterColon === 47 || afterColon === 92) {
    return null
  }
  return {
    driveLetter: pathValue[0].toUpperCase(),
    relativePath: pathValue.slice(2)
  }
}

// A POSIX backslash is part of a name; only Windows spelled paths treat it as a separator.
const WINDOWS_SEGMENT_SEPARATORS = /[\\/]+/
const POSIX_SEGMENT_SEPARATOR = /\/+/

function normalizeSegments(pathValue: string, separator: RegExp): string[] {
  const segments = pathValue.split(separator)
  const stack: string[] = []
  for (const segment of segments) {
    if (!segment || segment === '.') {
      continue
    }
    if (segment === '..') {
      if (stack.length > 0) {
        stack.pop()
      }
      continue
    }
    stack.push(segment)
  }

  return stack
}

export type NormalizeAbsolutePathOptions = {
  /** Compare POSIX paths by NFC spelling; only for hosts that treat NFC and NFD names as one file (macOS). */
  foldUnicode?: boolean
}

export function normalizeAbsolutePath(
  pathValue: string,
  options?: NormalizeAbsolutePathOptions
): NormalizedAbsolutePath | null {
  // Require a separator after the drive colon (or bare `D:` root) so `C:foo` is not read as `C:/foo`.
  const windowsDriveMatch = /^([A-Za-z]):(?:[\\/]([\s\S]*)|$)$/.exec(pathValue)
  if (windowsDriveMatch) {
    const driveLetter = windowsDriveMatch[1].toUpperCase()
    const suffix = normalizeSegments(windowsDriveMatch[2] ?? '', WINDOWS_SEGMENT_SEPARATORS).join(
      '/'
    )
    const normalized = suffix ? `${driveLetter}:/${suffix}` : `${driveLetter}:/`
    return {
      normalized,
      comparisonKey: normalized.toLowerCase(),
      rootKind: 'windows'
    }
  }

  const uncMatch = /^(?:\\\\|\/\/)([^\\/]+)[\\/]+([^\\/]+)(?:[\\/]*(.*))?$/.exec(pathValue)
  if (uncMatch) {
    const server = uncMatch[1]
    const share = uncMatch[2]
    const suffix = normalizeSegments(uncMatch[3] ?? '', WINDOWS_SEGMENT_SEPARATORS).join('/')
    const normalizedRoot = `//${server}/${share}`
    const normalized = suffix ? `${normalizedRoot}/${suffix}` : normalizedRoot
    return {
      normalized,
      comparisonKey: normalized.toLowerCase(),
      rootKind: 'unc'
    }
  }

  if (pathValue.startsWith('/')) {
    const normalized =
      `/${normalizeSegments(pathValue, POSIX_SEGMENT_SEPARATOR).join('/')}`.replace(/\/+$/, '') ||
      '/'
    return {
      normalized,
      comparisonKey: options?.foldUnicode ? normalized.normalize('NFC') : normalized,
      rootKind: 'posix'
    }
  }

  return null
}

function inferHomePathFromCwd(cwd: string): string | null {
  const normalizedCwd = normalizeAbsolutePath(cwd)
  if (!normalizedCwd) {
    return null
  }

  // Normalized spelling always separates segments with '/', even when names keep literal backslashes.
  const segments = normalizeSegments(normalizedCwd.normalized, POSIX_SEGMENT_SEPARATOR)
  if (normalizedCwd.rootKind === 'windows') {
    const [drive, usersSegment, userSegment] = segments
    if (!drive || !usersSegment || !userSegment || usersSegment.toLowerCase() !== 'users') {
      return null
    }
    return `${drive}/${usersSegment}/${userSegment}`
  }

  if (normalizedCwd.rootKind === 'posix') {
    const [rootParent, userSegment] = segments
    if ((rootParent === 'Users' || rootParent === 'home') && userSegment) {
      return `/${rootParent}/${userSegment}`
    }
    if (rootParent === 'root') {
      return '/root'
    }
  }

  return null
}

function normalizeExplicitHomePath(homePath: string | null | undefined): string | null {
  const trimmedHomePath = homePath?.trim()
  if (!trimmedHomePath) {
    return null
  }

  return normalizeAbsolutePath(trimmedHomePath)?.normalized ?? null
}

export function resolveTildePath(
  pathValue: string,
  cwd: string,
  homePath?: string | null
): string | null {
  if (!/^~[\\/]/.test(pathValue)) {
    return null
  }

  // Prefer explicit terminal home; remote/devcontainer cwd need not sit under the user’s home.
  const resolvedHomePath = normalizeExplicitHomePath(homePath) ?? inferHomePathFromCwd(cwd)
  const normalizedHome = resolvedHomePath ? normalizeAbsolutePath(resolvedHomePath) : null
  if (!normalizedHome) {
    return null
  }

  // A POSIX tilde-prefix ends at the first `/`, so `~\draft.txt` appends the literal name to home.
  return joinNormalizedAbsolutePath(
    normalizedHome,
    pathValue.slice(normalizedHome.rootKind === 'posix' ? 1 : 2)
  )
}

export function joinNormalizedAbsolutePath(
  normalizedBase: NormalizedAbsolutePath,
  relativePath: string
): string | null {
  const base = normalizedBase.normalized.replace(/\/$/, '')
  // Keep a POSIX relative name's leading backslash; only Windows roots strip both separators.
  const suffix = relativePath.replace(normalizedBase.rootKind === 'posix' ? /^\/+/ : /^[\\/]+/, '')
  // Resolve parent segments against the base while its drive or UNC share remains the root.
  return normalizeAbsolutePath(`${base}/${suffix}`)?.normalized ?? null
}

export function joinAbsolutePath(basePath: string, relativePath: string): string | null {
  const normalizedBase = normalizeAbsolutePath(basePath)
  if (!normalizedBase) {
    return null
  }
  return joinNormalizedAbsolutePath(normalizedBase, relativePath)
}

/** True for POSIX roots and WSL UNC roots (Linux guest filesystems where `:` is a legal filename character). */
export function isPosixPathRoot(normalizedBase: NormalizedAbsolutePath): boolean {
  return (
    normalizedBase.rootKind === 'posix' ||
    (normalizedBase.rootKind === 'unc' && isWslUncPath(normalizedBase.normalized))
  )
}

/** Convert a Git Bash/MSYS `/c/...` cwd to `C:\...` only when the workspace proves a non-WSL Windows host. */
export function normalizeWindowsHostMsysCwd(cwd: string, worktreePath?: string | null): string {
  if (
    cwd.charCodeAt(0) === 47 &&
    worktreePath &&
    isWindowsAbsolutePathLike(worktreePath) &&
    !isWslUncPath(worktreePath) &&
    /^\/[A-Za-z](?:\/|$)/.test(cwd)
  ) {
    return msysDrivePathToWindows(cwd)
  }
  return cwd
}

/** Resolve `C:reports/a.txt` against a same-drive Windows cwd; other drives or UNC roots stay unresolved. */
export function resolveWindowsDriveRelativePath(
  driveRelative: WindowsDriveRelativePath,
  normalizedCwd: NormalizedAbsolutePath
): string | null {
  if (
    normalizedCwd.rootKind !== 'windows' ||
    normalizedCwd.normalized[0] !== driveRelative.driveLetter
  ) {
    return null
  }
  return joinNormalizedAbsolutePath(normalizedCwd, driveRelative.relativePath)
}

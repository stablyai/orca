import { isWindowsAbsolutePathLike } from './cross-platform-path'
import { parseWslUncPath } from './wsl-paths'
import {
  classifyRejectedWindowsPath,
  sameWslDistroName,
  type WindowsPathAccess,
  type WindowsPathRejection
} from './windows-path-access'

export type TypedWslHostPath =
  | { ok: true; path: string }
  | { ok: false; rejection: WindowsPathRejection }

/**
 * A path typed or pasted for a WSL host, as that host spells it. Only Windows spellings, which the
 * host cannot use, are mapped or refused; every Linux or relative path stays exactly as typed.
 */
export function readTypedWslHostPath(typed: string, access: WindowsPathAccess): TypedWslHostPath {
  const path = withoutPastedWindowsPathWrapping(typed)
  if (!isWindowsAbsolutePathLike(path)) {
    return { ok: true, path }
  }
  const linuxPath = access.fromWindows(path)
  if (linuxPath !== null) {
    return { ok: true, path: linuxPath }
  }
  const rejection = classifyRejectedWindowsPath(path)
  if (rejection.kind === 'not-wsl' && path.startsWith('//')) {
    return { ok: true, path }
  }
  // `..` inside this distro has no mapping either; it is not another distro.
  return rejection.kind === 'other-distro' && sameWslDistroName(rejection.distro, access.wslDistro)
    ? { ok: false, rejection: { kind: 'not-wsl' } }
    : { ok: false, rejection }
}

/** Drops pasted spaces and Explorer's "Copy as path" quotes; a Linux name may really contain both. */
export function withoutPastedWindowsPathWrapping(typed: string): string {
  const trimmed = typed.trim()
  const path = /^"(.+)"$/.exec(trimmed)?.[1] ?? trimmed
  // `//wsl.localhost` and `//wsl$` are WSL's Windows spellings, not a POSIX double-slash path.
  const isWindowsSpelling =
    isWindowsAbsolutePathLike(path) && (!path.startsWith('//') || parseWslUncPath(path) !== null)
  return isWindowsSpelling ? path : typed
}

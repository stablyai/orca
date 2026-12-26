import { isPosixAbsolutePath, isWindowsAbsolutePathLike } from './cross-platform-path'
import {
  classifyRejectedWindowsPath,
  sameWslDistroName,
  type WindowsPathAccess,
  type WindowsPathRejection
} from './windows-path-access'

export type TypedWslHostPath =
  | { ok: true; path: string }
  | { ok: false; rejection: WindowsPathRejection }

/** A path typed or pasted for a WSL host, as that host spells it. Linux and relative paths stay as typed. */
export function readTypedWslHostPath(typed: string, access: WindowsPathAccess): TypedWslHostPath {
  const path = withoutCopyAsPathQuotes(typed)
  const linuxPath = access.fromWindows(path)
  if (linuxPath !== null) {
    return { ok: true, path: linuxPath }
  }
  const rejection = classifyRejectedWindowsPath(path)
  if (rejection.kind === 'not-wsl') {
    return path.startsWith('\\\\') ? { ok: false, rejection } : { ok: true, path }
  }
  // `..` inside this distro has no Windows mapping either; it is not another distro.
  return rejection.kind === 'other-distro' && sameWslDistroName(rejection.distro, access.wslDistro)
    ? { ok: false, rejection: { kind: 'not-wsl' } }
    : { ok: false, rejection }
}

/** Explorer's "Copy as path" adds quotes; a relative name may really contain them. */
function withoutCopyAsPathQuotes(typed: string): string {
  const inner = /^"(.+)"$/.exec(typed.trim())?.[1]
  return inner && (isWindowsAbsolutePathLike(inner) || isPosixAbsolutePath(inner)) ? inner : typed
}

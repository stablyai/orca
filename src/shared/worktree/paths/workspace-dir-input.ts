import { isRuntimePathAbsolute } from '../../file-access/cross-platform-path'

/** Leading whitespace before absolute, home, or dot-prefixed paths creates unintended folders like " .orca" (STA-14308, #61959). */
export function normalizeWorkspaceDirInput(value: string, isWindowsHost: boolean): string {
  const start = value.trimStart()
  // Trailing characters and plain relative names stay byte-exact: they can be part of a real folder name.
  return isRuntimePathAbsolute(start, isWindowsHost ? 'windows' : 'posix') ||
    isHomePrefixedPath(start, isWindowsHost) ||
    start.startsWith('.')
    ? start
    : value
}

// Only the shapes main expands; ~\ is a home path on Windows alone.
function isHomePrefixedPath(value: string, isWindowsHost: boolean): boolean {
  return value === '~' || value.startsWith('~/') || (isWindowsHost && value.startsWith('~\\'))
}

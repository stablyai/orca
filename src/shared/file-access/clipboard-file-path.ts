import { isWindowsAbsolutePathLike } from '../file-access/cross-platform-path'

/** Desktop clipboard rules: only a locally openable Windows absolute path changes separators. */
export function formatHostFilePath(
  filePath: string,
  options: { platform: string; webClient: boolean; localOpenable: boolean }
): string {
  if (
    options.platform !== 'win32' ||
    options.webClient ||
    !options.localOpenable ||
    !isWindowsAbsolutePathLike(filePath)
  ) {
    return filePath
  }
  return filePath.replace(/\//g, '\\')
}

import * as path from 'node:path'
import { isWindowsAbsolutePathLike } from '../file-access/cross-platform-path'

/** True for drive/mount/UNC share roots (e.g. `/`, `C:\`, `\\server\share`) that must never be recursively watched. */
export function isFilesystemDriveRoot(
  targetPath: string,
  platform: NodeJS.Platform = process.platform
): boolean {
  if (!targetPath) {
    return false
  }
  if (platform === 'win32' || isWindowsAbsolutePathLike(targetPath)) {
    const normalized = path.win32.normalize(targetPath)
    const parsed = path.win32.parse(normalized)
    if (parsed.root !== '' && parsed.dir === parsed.root && parsed.base === '') {
      return true
    }
    return (
      /^\\\\[?.]\\[a-zA-Z]:\\?$/.test(normalized) ||
      /^\\\\[?.]\\UNC\\[^\\]+\\[^\\]+\\?$/i.test(normalized)
    )
  }
  const normalized = path.posix.normalize(targetPath)
  const parsed = path.posix.parse(normalized)
  return parsed.root !== '' && parsed.dir === parsed.root && parsed.base === ''
}

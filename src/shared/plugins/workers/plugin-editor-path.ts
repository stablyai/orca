import { isWindowsAbsolutePathLike } from '../../file-access/cross-platform-path'
import { pluginPathSegmentError } from '../installation/plugin-path-safety'

/** The wire uses slash separators. Only a Windows target imposes Windows filename rules. */
export function isPluginEditorPath(path: string, root?: string): boolean {
  if (
    path.length > 4096 ||
    path.includes('\0') ||
    path.includes('\\') ||
    isWindowsAbsolutePathLike(path)
  ) {
    return false
  }
  const windows = root !== undefined && isWindowsAbsolutePathLike(root)
  return path.split('/').every((part) => {
    if (part === '' || part === '.' || part === '..') {
      return false
    }
    return !windows || pluginPathSegmentError(part) === null
  })
}

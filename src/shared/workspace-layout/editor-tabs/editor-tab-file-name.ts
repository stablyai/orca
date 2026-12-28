import {
  getRuntimePathBasename,
  isWindowsAbsolutePathLike
} from '../../file-access/cross-platform-path'

/** A backslash is a POSIX name character, so it splits folders only when the file's absolute path is Windows. */
export function editorTabFileName(relativePath: string, filePath: string): string {
  return getRuntimePathBasename(
    relativePath,
    isWindowsAbsolutePathLike(filePath) ? 'windows' : 'posix'
  )
}

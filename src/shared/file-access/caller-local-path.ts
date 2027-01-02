import { isAbsolute, posix, resolve as resolvePath, win32 } from 'node:path'
import { resolveRealPathSync } from './real-path-sync'
import {
  isWslUncPath,
  toWindowsWslDrivePath,
  toWindowsWslNameChars,
  toWindowsWslUncPath
} from './wsl-paths'

/** A path a caller on this machine typed, resolved against its cwd as its shell would. */
export function resolveCallerLocalPath(
  inputPath: string,
  cwd: string,
  wslDistro: string | null
): string {
  // A Linux absolute path from a WSL shell names a distro file, even when cwd is a drive path.
  if (wslDistro && inputPath.startsWith('/') && !inputPath.startsWith('//')) {
    const linuxPath = posix.normalize(inputPath)
    // WSL refuses drive mounts over UNC, and a UNC cwd keeps its \\wsl$ or \\wsl.localhost spelling.
    return (
      toWindowsWslDrivePath(linuxPath) ??
      win32.resolve(
        isWslUncPath(cwd) ? cwd : toWindowsWslUncPath('/', wslDistro),
        toWindowsWslNameChars(linuxPath)
      )
    )
  }
  if (process.platform === 'win32') {
    return resolvePath(cwd, inputPath)
  }
  const typed = isAbsolute(inputPath) ? inputPath : `${cwd}/${inputPath}`
  return resolvePath(followLinkBeforeParent(typed, resolveRealPathSync))
}

/** A link before `..` leads to another folder than the text does, so that folder is read from disk. */
export function followLinkBeforeParent(
  path: string,
  realPath: (path: string) => string | null
): string {
  const upward = path.match(/^(.*\/\.\.)(?:\/(.*))?$/s)
  const folder = upward && realPath(upward[1])
  return folder && folder !== realPath(posix.normalize(upward[1]))
    ? `${folder}/${upward[2] ?? ''}`
    : path
}

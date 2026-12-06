import { posix, resolve as resolvePath, win32 } from 'node:path'
import { isWslUncPath, toLinuxPath, toWindowsWslDrivePath, toWindowsWslUncPath } from './wsl-paths'

/** A drive-relative path such as `C:notes`: Windows resolves it against that drive's own directory. */
const DRIVE_PREFIX = /^[A-Za-z]:/

/** A path a caller on this machine typed, resolved against its cwd as its shell would. */
export function resolveCallerLocalPath(
  inputPath: string,
  cwd: string,
  wslDistro: string | null
): string {
  // A WSL shell's `..` climbs out of a mounted drive, not out of the drive root; any other cwd resolves as it always did.
  if (
    wslDistro &&
    !win32.isAbsolute(inputPath) &&
    !DRIVE_PREFIX.test(inputPath) &&
    /^[A-Za-z]:[/\\]/.test(cwd)
  ) {
    const linuxPath = posix.normalize(posix.join(toLinuxPath(cwd), inputPath))
    return toWindowsWslDrivePath(linuxPath) ?? toWindowsWslUncPath(linuxPath, wslDistro)
  }
  // A Linux absolute path from a WSL shell names a distro file, even when cwd is a drive path.
  if (wslDistro && inputPath.startsWith('/') && !inputPath.startsWith('//')) {
    const linuxPath = posix.normalize(inputPath)
    // WSL refuses drive mounts over UNC, and a UNC cwd keeps its \\wsl$ or \\wsl.localhost spelling.
    return (
      toWindowsWslDrivePath(linuxPath) ??
      win32.resolve(isWslUncPath(cwd) ? cwd : toWindowsWslUncPath('/', wslDistro), linuxPath)
    )
  }
  return resolvePath(cwd, inputPath)
}

import { homedir } from 'node:os'
import { join } from 'node:path'
import { isWindowsFnmDefaultAliasDir } from './fnm-default-alias-dirs'

export function getWindowsPackageManagerBinDirectories(homePath: string): string[] {
  return [
    join(homePath, 'AppData', 'Roaming', 'npm'),
    join(homePath, 'AppData', 'Local', 'pnpm'),
    join(homePath, 'AppData', 'Local', 'Yarn', 'bin')
  ]
}

/** Windows seeds that only backfill: leading PATH would let fnm default shadow an inherited Node,
 *  or a stale npm/pnpm/Yarn CLI shadow a native install already on PATH (#64287). */
export function isWindowsAppendOnlySeedDir(path: string): boolean {
  return (
    isWindowsFnmDefaultAliasDir(path) ||
    (process.platform === 'win32' &&
      getWindowsPackageManagerBinDirectories(homedir()).includes(path))
  )
}

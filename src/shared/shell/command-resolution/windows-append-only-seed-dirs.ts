import { join } from 'node:path'
import { getFnmPathSeedDirectories } from './fnm-default-alias-dirs'

export function getWindowsPackageManagerBinDirectories(homePath: string): string[] {
  return [
    join(homePath, 'AppData', 'Roaming', 'npm'),
    join(homePath, 'AppData', 'Local', 'pnpm'),
    join(homePath, 'AppData', 'Local', 'Yarn', 'bin'),
    // GitHub's Copilot CLI MSI.
    join(homePath, 'AppData', 'Local', 'GitHubCopilotCLI')
  ]
}

/** Windows seeds that only backfill: leading PATH would let fnm default shadow an inherited Node,
 *  or a stale npm/pnpm/Yarn CLI shadow a native install already on PATH (#64287). */
export function getWindowsAppendOnlySeedDirectories(homePath: string): string[] {
  return [
    ...getFnmPathSeedDirectories('win32', homePath),
    ...getWindowsPackageManagerBinDirectories(homePath)
  ]
}

export function isWindowsAppendOnlySeedDir(path: string, homePath: string): boolean {
  return (
    process.platform === 'win32' && getWindowsAppendOnlySeedDirectories(homePath).includes(path)
  )
}

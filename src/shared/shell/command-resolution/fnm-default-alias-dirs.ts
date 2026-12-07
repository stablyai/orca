import { homedir } from 'node:os'
import { join, win32 } from 'node:path'
import { windowsRoamingSubdirectories } from './windows-roaming-npm-dirs'

/** fnm's `default` alias dir. Windows: FNM_DIR, else %APPDATA%\fnm, else legacy ~\.fnm; node.exe has no bin subdir (#11356). */
export function getFnmDefaultAliasDirectories(
  platform: NodeJS.Platform,
  homePath: string,
  appDataEnv?: string | null
): string[] {
  if (platform !== 'win32') {
    return [join(homePath, '.fnm', 'aliases', 'default', 'bin')]
  }
  const fnmDir = process.env.FNM_DIR
  const legacyHome = homePath.trim() ? [win32.join(homePath.trim(), '.fnm')] : []
  const baseDirs = fnmDir
    ? [fnmDir]
    : [...windowsRoamingSubdirectories(homePath, 'fnm', appDataEnv), ...legacyHome]
  return baseDirs.map((baseDir) => win32.join(baseDir, 'aliases', 'default'))
}

/** Windows fnm default only backfills a missing node; leading PATH would shadow an inherited system/nvm-windows/`fnm use` Node. */
export function isWindowsFnmDefaultAliasDir(path: string): boolean {
  return (
    process.platform === 'win32' &&
    getFnmDefaultAliasDirectories(process.platform, homedir()).includes(path)
  )
}

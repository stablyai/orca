import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

/** fnm's `default` alias dirs, with explicit FNM_DIR before modern and legacy locations.
 * Windows uses %APPDATA%\fnm; node.exe has no bin subdir (#11356). */
export function getFnmDefaultAliasDirectories(
  platform: NodeJS.Platform,
  homePath: string
): string[] {
  const fnmDir = process.env.FNM_DIR
  if (platform !== 'win32') {
    const xdgDataHome = process.env.XDG_DATA_HOME
    const dataHome =
      xdgDataHome && isAbsolute(xdgDataHome) ? xdgDataHome : join(homePath, '.local', 'share')
    const baseDirs = fnmDir ? [fnmDir] : [join(dataHome, 'fnm'), join(homePath, '.fnm')]
    if (!fnmDir && platform === 'darwin') {
      baseDirs.push(join(homePath, 'Library', 'Application Support', 'fnm'))
    }
    return baseDirs.map((baseDir) => join(baseDir, 'aliases', 'default', 'bin'))
  }
  const appData = process.env.APPDATA || join(homePath, 'AppData', 'Roaming')
  const baseDirs = fnmDir ? [fnmDir] : [join(appData, 'fnm'), join(homePath, '.fnm')]
  return baseDirs.map((baseDir) => join(baseDir, 'aliases', 'default'))
}

/** Windows fnm default only backfills a missing node; leading PATH would shadow an inherited system/nvm-windows/`fnm use` Node. */
export function isWindowsFnmDefaultAliasDir(path: string): boolean {
  return (
    process.platform === 'win32' &&
    getFnmDefaultAliasDirectories(process.platform, homedir()).includes(path)
  )
}

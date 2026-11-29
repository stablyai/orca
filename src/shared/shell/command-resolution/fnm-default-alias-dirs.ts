import { homedir } from 'node:os'
import { join } from 'node:path'

/** fnm keeps installs under FNM_DIR, else a platform data dir; `default` is a symlink to one version. */
function getFnmBaseDirectories(platform: NodeJS.Platform, homePath: string): string[] {
  if (platform === 'win32') {
    const fnmDir = process.env.FNM_DIR
    const appData = process.env.APPDATA || join(homePath, 'AppData', 'Roaming')
    return fnmDir ? [fnmDir] : [join(appData, 'fnm'), join(homePath, '.fnm')]
  }
  // fnm's Linux default is the XDG data dir, not the legacy ~/.fnm; macOS uses Application Support.
  return [
    process.env.FNM_DIR,
    join(homePath, '.local', 'share', 'fnm'),
    join(homePath, 'Library', 'Application Support', 'fnm'),
    join(homePath, '.fnm')
  ].filter((dir): dir is string => Boolean(dir))
}

/** fnm's `default` alias dir. Windows: no bin subdir (node.exe lives at the version root). */
export function getFnmDefaultAliasDirectories(
  platform: NodeJS.Platform,
  homePath: string
): string[] {
  const directories = getFnmBaseDirectories(platform, homePath).map((baseDir) =>
    platform === 'win32'
      ? join(baseDir, 'aliases', 'default')
      : join(baseDir, 'aliases', 'default', 'bin')
  )
  return [...new Set(directories)]
}

/** Windows fnm default only backfills a missing node; leading PATH would shadow an inherited system/nvm-windows/`fnm use` Node. */
export function isWindowsFnmDefaultAliasDir(path: string): boolean {
  return (
    process.platform === 'win32' &&
    getFnmDefaultAliasDirectories(process.platform, homedir()).includes(path)
  )
}

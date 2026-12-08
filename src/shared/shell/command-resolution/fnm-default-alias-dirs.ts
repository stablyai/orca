import { homedir } from 'node:os'
import { join, posix } from 'node:path'
import type { CliFsReads } from './cli-fs-reads'

/** fnm `default` alias dirs seeded into startup PATH (no I/O). POSIX: legacy ~/.fnm only, on purpose.
 *  Windows: FNM_DIR, else %APPDATA%\fnm, else legacy ~\.fnm; node.exe has no bin subdir (#11356). */
export function getFnmPathSeedDirectories(platform: NodeJS.Platform, homePath: string): string[] {
  if (platform !== 'win32') {
    return [join(homePath, '.fnm', 'aliases', 'default', 'bin')]
  }
  const fnmDir = process.env.FNM_DIR
  const appData = process.env.APPDATA || join(homePath, 'AppData', 'Roaming')
  const baseDirs = fnmDir ? [fnmDir] : [join(appData, 'fnm'), join(homePath, '.fnm')]
  return baseDirs.map((baseDir) => join(baseDir, 'aliases', 'default'))
}

// fnm's XDG lookup ignores relative values; a relative FNM_DIR would resolve against Orca's cwd, not the user's shell.
function absoluteEnvDir(name: string): string | undefined {
  const value = process.env[name]
  return value && posix.isAbsolute(value) ? value : undefined
}

/** PATH-miss fallback fnm `default` alias dirs: on POSIX every existing fnm base dir, in fnm's order
 *  (src/directories.rs): FNM_DIR, the XDG data dir, legacy ~/.fnm, then macOS's Application Support.
 *  Later dirs stay so a CLI left in an older install is still found. Run with cli-fs-reads. */
export function* fnmDefaultAliasDirectories(
  platform: NodeJS.Platform,
  homePath: string
): CliFsReads<string[]> {
  if (platform === 'win32') {
    return getFnmPathSeedDirectories(platform, homePath)
  }
  const dataHome = absoluteEnvDir('XDG_DATA_HOME') ?? join(homePath, '.local', 'share')
  const fnmDir = absoluteEnvDir('FNM_DIR')
  const baseDirs = [...(fnmDir ? [fnmDir] : []), join(dataHome, 'fnm'), join(homePath, '.fnm')]
  if (platform === 'darwin') {
    baseDirs.push(join(homePath, 'Library', 'Application Support', 'fnm'))
  }
  const directories: string[] = []
  for (const baseDir of new Set(baseDirs)) {
    if ((yield { kind: 'dirs', path: baseDir }) !== null) {
      directories.push(join(baseDir, 'aliases', 'default', 'bin'))
    }
  }
  return directories
}

/** Windows fnm default only backfills a missing node; leading PATH would shadow an inherited system/nvm-windows/`fnm use` Node. */
export function isWindowsFnmDefaultAliasDir(path: string): boolean {
  return (
    process.platform === 'win32' &&
    getFnmPathSeedDirectories(process.platform, homedir()).includes(path)
  )
}

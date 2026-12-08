import { join } from 'node:path'
import { getFnmDefaultAliasDirectories } from './fnm-default-alias-dirs'
import { windowsRoamingNpmDirectories } from './windows-roaming-npm-dirs'

/** Platform fallback directories for version managers and global CLI package managers. */
export function getBaseVersionManagerDirectories(
  platform: NodeJS.Platform,
  homePath: string,
  appDataEnv?: string | null,
  includeRoamingNpm = true
): string[] {
  const directories = [
    join(homePath, '.volta', 'bin'),
    join(homePath, '.asdf', 'shims'),
    ...getFnmDefaultAliasDirectories(platform, homePath, appDataEnv),
    join(homePath, '.local', 'share', 'mise', 'shims')
  ]

  if (platform === 'win32') {
    // Native Windows Claude installs here; GUI launches may lack the user PATH entry.
    directories.push(join(homePath, '.local', 'bin'))
    // Codex's official Windows installer; also absent from a GUI launch's PATH until restart.
    directories.push(join(homePath, 'AppData', 'Local', 'Programs', 'OpenAI', 'Codex', 'bin'))
    // Antigravity's official Windows installer; also absent from a GUI launch's PATH until restart.
    directories.push(join(homePath, 'AppData', 'Local', 'agy', 'bin'))
    // Qwen Code's standalone Windows installer places its qwen.cmd shim here.
    directories.push(join(homePath, 'AppData', 'Local', 'qwen-code', 'bin'))
    if (includeRoamingNpm) {
      directories.push(...windowsRoamingNpmDirectories(homePath, appDataEnv))
    }
    directories.push(join(homePath, 'AppData', 'Local', 'pnpm'))
    directories.push(join(homePath, 'AppData', 'Local', 'Yarn', 'bin'))
  } else {
    directories.push(join(homePath, '.local', 'bin'))
    // pnpm global bins vary by platform, unlike npm’s ~/.local/bin.
    if (platform === 'darwin') {
      directories.push(join(homePath, 'Library', 'pnpm'))
    } else {
      directories.push(join(homePath, '.local', 'share', 'pnpm'))
    }
    directories.push(join(homePath, '.yarn', 'bin'))
  }

  directories.push(join(homePath, '.bun', 'bin'))
  return directories
}

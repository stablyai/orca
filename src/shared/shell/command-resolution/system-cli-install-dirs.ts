import { join } from 'node:path'
import { getWindowsPackageManagerBinDirectories } from './windows-append-only-seed-dirs'

export function getBaseVersionManagerDirectories(
  platform: NodeJS.Platform,
  homePath: string,
  fnmDirectories: string[]
): string[] {
  const dirs = [
    join(homePath, '.volta', 'bin'),
    join(homePath, '.asdf', 'shims'),
    ...fnmDirectories,
    join(homePath, '.local', 'share', 'mise', 'shims'),
    join(homePath, '.local', 'bin')
  ]
  if (platform === 'win32') {
    // Official standalone Windows installers (Claude, Codex, Antigravity, Qwen) absent from GUI PATH until restart.
    dirs.push(
      join(homePath, 'AppData', 'Local', 'Programs', 'OpenAI', 'Codex', 'bin'),
      join(homePath, 'AppData', 'Local', 'agy', 'bin'),
      join(homePath, 'AppData', 'Local', 'qwen-code', 'bin'),
      ...getWindowsPackageManagerBinDirectories(homePath)
    )
  } else {
    // pnpm global bins vary by platform, unlike npm’s ~/.local/bin.
    dirs.push(
      platform === 'darwin'
        ? join(homePath, 'Library', 'pnpm')
        : join(homePath, '.local', 'share', 'pnpm'),
      join(homePath, '.yarn', 'bin')
    )
  }
  dirs.push(join(homePath, '.bun', 'bin'))
  return dirs
}

/** Lookup-only fallback: prepending system dirs to inherited PATH would reorder the user’s binaries (#18234).
 * Keep system-block order aligned with patchPackagedProcessPath/POSIX_VERSION_MANAGER_BIN_DIRS; cross-block precedence differs
 * for ~/.local/bin, which precedes this fallback but follows seeded system dirs. Do not hoist system paths above version managers.
 * Omit sbin/~/bin, /usr/bin, /bin, and off-darwin /opt/homebrew; Linuxbrew has its own prefix. Include installer-owned .opencode/.vite-plus (#829), .grok (#17590), .minimax-code, .kimi-code, .kilo and .mimocode bins.
 * Exception: a newly discovered CLI with sibling node may prepend that dir only to its child PATH for runtime pairing (#10932). */
export function getSystemCliInstallDirectories(
  platform: NodeJS.Platform,
  homePath: string
): string[] {
  // Both lookup and seeded system blocks cover POSIX only; Windows installer paths remain outside this fallback.
  if (platform === 'win32') {
    return []
  }
  const directories: string[] = []
  if (platform === 'darwin') {
    // Apple Silicon Homebrew; Intel Homebrew shares /usr/local with npm's prefix.
    directories.push('/opt/homebrew/bin')
  }
  directories.push('/usr/local/bin')
  if (platform === 'linux') {
    // Avoid phantom snap/Linuxbrew probes off Linux, matching seeded PATH.
    directories.push('/snap/bin', '/home/linuxbrew/.linuxbrew/bin')
  }
  directories.push(
    '/nix/var/nix/profiles/default/bin',
    join(homePath, '.nix-profile', 'bin'),
    join(homePath, '.opencode', 'bin'),
    join(homePath, '.vite-plus', 'bin'),
    join(homePath, '.grok', 'bin'),
    join(homePath, '.minimax-code', 'bin'),
    join(homePath, '.kimi-code', 'bin'),
    join(homePath, '.kilo', 'bin'),
    join(homePath, '.mimocode', 'bin')
  )
  if (platform === 'darwin') {
    // MacPorts last, matching the seed; ungated since a lookup miss costs the same stat as the seed's `port` gate.
    directories.push('/opt/local/bin')
  }
  return directories
}

import { parseWslUncPath } from '../../file-access/wsl-paths'
import { findGitSubcommandIndex, hasLeadingGitConfig } from '../commands/git-command-classification'

const WINDOWS_LONG_PATH_GIT_ARGS = ['-c', 'core.longpaths=true'] as const
const LONG_PATHS_CONFIG_KEY = /^core\.longpaths(?:=|$)/i

/** Enable core.longpaths per invocation without changing user config (supported since Git 1.9).
 * Use cwd, not configured distro: Windows paths may still use git.exe; only real WSL UNC paths opt out. */
export function windowsLongPathGitArgs(
  cwd: string,
  platform: NodeJS.Platform = process.platform
): string[] {
  if (platform !== 'win32' || parseWslUncPath(cwd)) {
    return []
  }
  return [...WINDOWS_LONG_PATH_GIT_ARGS]
}

/** For argv native Windows git.exe will run: without core.longpaths, Git cannot see a file it checked
 * out past MAX_PATH, reports it deleted, and Stage All + Commit deletes it from the repo. */
export function withWindowsLongPathGitArgs(args: string[]): string[] {
  const subcommandIndex = findGitSubcommandIndex(args)
  if (
    subcommandIndex === -1 ||
    // A command-line origin in `config --list --show-origin` would defeat the repo-shared config cache.
    args[subcommandIndex] === 'config' ||
    hasLeadingGitConfig(args, subcommandIndex, LONG_PATHS_CONFIG_KEY)
  ) {
    return args
  }
  return [...WINDOWS_LONG_PATH_GIT_ARGS, ...args]
}

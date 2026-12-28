/**
 * The Worktree location setting of a project in a distro. A Windows folder there (`C:\\trees`) is
 * ignored: new worktrees go to the distro's own folder, so such a setting must not keep it here.
 */
import { wslUncPathToLinux, isWslUncPath } from '../file-access/wsl-paths'
import type { Repo } from '../repository/repo-types'
import { wslMoveSourcePathToLinux, type WslMappedDrive } from './wsl-mapped-drive-paths'

type LocatedRepo = Pick<Repo, 'path' | 'worktreeBasePath'>

const isWindowsFolder = (path: string): boolean =>
  /^(?:[A-Za-z]:[\\/]|\\|\/\/)/.test(path) && !isWslUncPath(path)

/** The setting when it names a Windows folder no drive maps into the distro; else null. */
function windowsLocation(
  repo: LocatedRepo,
  distro: string,
  mappedDrives: readonly WslMappedDrive[]
): string | null {
  const location = repo.worktreeBasePath
  return location &&
    isWindowsFolder(location) &&
    wslMoveSourcePathToLinux(location, distro, mappedDrives) === null
    ? location
    : null
}

/** Whether the project's worktrees go inside the distro whatever Windows folder the setting names. */
export function ignoresWindowsWorktreeLocation(
  repo: LocatedRepo,
  distro: string,
  mappedDrives: readonly WslMappedDrive[],
  /** The distro whose Git makes its worktrees; undefined for Git for Windows. */
  gitDistro: string | undefined
): boolean {
  return (
    windowsLocation(repo, distro, mappedDrives) !== null &&
    (wslUncPathToLinux(repo.path, distro) !== null ||
      gitDistro?.toLowerCase() === distro.toLowerCase())
  )
}

/** The moving row as the host gets it: a Windows folder means nothing there. */
export function withoutWindowsWorktreeLocation(
  repo: Repo,
  distro: string,
  mappedDrives: readonly WslMappedDrive[] = []
): Repo {
  if (windowsLocation(repo, distro, mappedDrives) === null) {
    return repo
  }
  const { worktreeBasePath: _ignored, ...rest } = repo
  return rest
}

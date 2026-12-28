/** Every folder a project names, and which of them keep it from moving with its distro. */
import type { Repo } from '../repository/repo-types'
import { normalizeRuntimePathForComparison } from '../file-access/cross-platform-path'
import { isDrvfsLinuxPath, resolveWslRepoWorktreeBasePath } from '../file-access/wsl-paths'
import { ignoresWindowsWorktreeLocation } from './wsl-move-worktree-location'
import {
  toWslDistroUncPath,
  wslMoveSourcePathToLinux,
  type WslMappedDrive
} from './wsl-mapped-drive-paths'

/** The project fields that name a folder. */
export type WslMoveRepoFolderFields = Pick<
  Repo,
  | 'path'
  | 'worktreeBasePath'
  | 'folderUpgradeGitRootPath'
  | 'customWorktreeVisibilitySources'
  | 'externalWorktreeInboxBaselinePaths'
  | 'importedExternalWorktreePaths'
>

export function wslMoveRepoPaths(repo: WslMoveRepoFolderFields): string[] {
  return wslMoveMappedRepoPaths(repo, [])
}

/** Relative and Linux worktree locations resolve against the project's share spelling. */
export function wslMoveMappedRepoPaths(
  repo: WslMoveRepoFolderFields,
  mappedDrives: readonly WslMappedDrive[]
): string[] {
  const base = worktreeLocationOf(repo, mappedDrives)
  return [repo.path, ...(base ? [base] : []), ...otherFolders(repo)]
}

function worktreeLocationOf(
  repo: WslMoveRepoFolderFields,
  mappedDrives: readonly WslMappedDrive[]
): string | null {
  if (!repo.worktreeBasePath) {
    return null
  }
  const repoPath = toWslDistroUncPath(repo.path, mappedDrives)
  const base = resolveWslRepoWorktreeBasePath(repoPath, repo.worktreeBasePath)
  return isRelative(base) ? posixJoinUnc(repoPath, base) : base
}

function otherFolders(repo: WslMoveRepoFolderFields): string[] {
  return [
    ...(repo.folderUpgradeGitRootPath ? [repo.folderUpgradeGitRootPath] : []),
    ...(repo.customWorktreeVisibilitySources ?? []).map((source) => source.rootPath),
    ...(repo.externalWorktreeInboxBaselinePaths ?? []),
    ...(repo.importedExternalWorktreePaths ?? [])
  ]
}

/** Drive-relative C:trees stays on Windows. */
function isRelative(path: string): boolean {
  return !/^(?:[A-Za-z]:|[\\/])/.test(path)
}

function posixJoinUnc(repoUnc: string, relative: string): string {
  return `${repoUnc.replace(/[\\/]+$/, '')}/${relative.replace(/\\/g, '/')}`
}

export type WslMoveOutsideFolders = {
  /** Its Worktree location setting, when that points outside the distro. */
  worktreeLocation?: string
  /** Its other folders outside the distro, each once. */
  folders: string[]
}

/** A project's folders outside `distro`; null when a move could take them all. */
export function wslMoveOutsideFolders(
  repo: WslMoveRepoFolderFields,
  distro: string,
  mappedDrives: readonly WslMappedDrive[],
  /** The distro whose Git makes its worktrees; undefined for Git for Windows, or where not known. */
  gitDistro?: string
): WslMoveOutsideFolders | null {
  const isOutside = (path: string): boolean =>
    wslMoveSourcePathToLinux(path, distro, mappedDrives) === null
  const base = worktreeLocationOf(repo, mappedDrives)
  // `/mnt/c` is a Windows drive, not the distro; for a project there it isn't what keeps it here.
  const isOnDrive = (path: string): boolean =>
    isDrvfsLinuxPath(wslMoveSourcePathToLinux(path, distro, mappedDrives)?.toLowerCase() ?? '')
  const isBlocking = (path: string): boolean =>
    isOutside(path) || (isOnDrive(path) && !isOnDrive(repo.path))
  const folders = new Map(
    [repo.path, ...otherFolders(repo)]
      .filter(isBlocking)
      .map((path) => [normalizeRuntimePathForComparison(path), path] as const)
  )
  const worktreeLocation =
    base &&
    isOutside(base) &&
    !ignoresWindowsWorktreeLocation(repo, distro, mappedDrives, gitDistro)
      ? base
      : null
  return worktreeLocation || folders.size > 0
    ? { ...(worktreeLocation ? { worktreeLocation } : {}), folders: [...folders.values()] }
    : null
}

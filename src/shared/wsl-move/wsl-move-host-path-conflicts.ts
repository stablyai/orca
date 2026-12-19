/**
 * Projects the host's commit would refuse (orcad_migration_repository_path_conflict): their folder
 * is already a different project on the host, or another project of this move has it first. They
 * stay on this computer and are listed, so one duplicate never blocks the rest of the distro.
 */
import { normalizeRuntimePathForComparison } from '../file-access/cross-platform-path'
import { wslMoveSourcePathToLinux, type WslMappedDrive } from './wsl-mapped-drive-paths'

type PathRow = { readonly id: string; readonly path: string }

/** Why such a project stays: a folder that is another project on the host, or named twice. */
export type WslMovePathConflict = 'host-path-conflict' | 'move-path-duplicate'

/**
 * `moving` repos to leave out, with why; the host's rows and earlier `moving` rows keep a folder.
 * `moving` must hold no id the host already has: the plan lists those as held, not moving.
 */
export function wslMoveHostPathConflicts(
  moving: readonly PathRow[],
  /** The host's own repositories, as it lists them (Linux paths). */
  hostRepos: readonly PathRow[],
  distro: string,
  mappedDrives: readonly WslMappedDrive[]
): Map<string, WslMovePathConflict> {
  const onHost = new Set(hostRepos.map((repo) => normalizeRuntimePathForComparison(repo.path)))
  const inMove = new Set<string>()
  const conflicts = new Map<string, WslMovePathConflict>()
  for (const repo of moving) {
    // The host compares the path the move rewrites the row to.
    const linux = wslMoveSourcePathToLinux(repo.path, distro, mappedDrives)
    if (linux === null) {
      continue
    }
    const key = normalizeRuntimePathForComparison(linux)
    if (onHost.has(key)) {
      conflicts.set(repo.id, 'host-path-conflict')
    } else if (inMove.has(key)) {
      conflicts.set(repo.id, 'move-path-duplicate')
    } else {
      inMove.add(key)
    }
  }
  return conflicts
}

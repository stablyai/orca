/**
 * What a committed WSL move's renderer stores ask of a key: does it name a moved local workspace,
 * and what are that workspace's id and paths on the host. Ids keep their repo; only a UNC path of
 * the moved distro changes, as the main-side rewrite (wsl-move-rewrite-scope.ts) maps it.
 */
import { parseWorkspaceKey } from '../workspace/identity/workspace-scope'
import {
  wslMappedDriveComparisonKeyToLinux,
  wslMappedDriveOf,
  wslMoveSourcePathToLinux
} from './wsl-mapped-drive-paths'
import { getRepoIdFromWorktreeId, rewriteWorktreeIdPath } from '../worktree/id'
import type { WslMovePendingRendererRewrite } from './wsl-move-renderer-rewrite-types'

export type WslMoveRendererRewriteScope = {
  /** The host's form of a moved local worktree id or workspace key; null for anything else. */
  hostWorktreeId: (worktreeId: string) => string | null
  /** The host's path for a UNC path of the moved distro; null for anything else. */
  hostPath: (path: string) => string | null
  /** `hostPath` for a file that must run in the distro: nothing on a Windows drive counts. */
  hostDistroPath: (path: string) => string | null
  /** Whether a host path lies in one of the moved projects' directories. */
  inMovedRoot: (hostPath: string) => boolean
  /** The host's route, in the shape the renderer resolves for a runtime-owned worktree. */
  hostRoute: { executionHostId: `runtime:${string}`; runtimeEnvironmentId: string }
}

// `normalizeRuntimePathForComparison` folds both UNC spellings of a WSL path into this form.
const COMPARISON_FORM = /^\/\/wsl\/([^/]+)(\/[\s\S]*)?$/

export function wslMoveRendererRewriteScope(
  move: Pick<
    WslMovePendingRendererRewrite,
    | 'distro'
    | 'scopeRepoIds'
    | 'scopeFolderWorkspaceIds'
    | 'destinationHostId'
    | 'destinationEnvironmentId'
    | 'scopeRootPaths'
    | 'mappedDrives'
    | 'unmovedWorktreePaths'
  >
): WslMoveRendererRewriteScope {
  const repoIds = new Set(move.scopeRepoIds)
  const folderIds = new Set(move.scopeFolderWorkspaceIds)
  const distro = move.distro.toLowerCase()
  const mappedDrives = move.mappedDrives ?? []
  const hostPath = (path: string): string | null => {
    if (move.unmovedWorktreePaths?.includes(path)) {
      return null
    }
    // A folded `w:/…` key lost the case Linux needs; the moved roots restore it.
    const key = wslMappedDriveComparisonKeyToLinux(path, distro, mappedDrives, move.scopeRootPaths)
    const linux = key ?? wslMoveSourcePathToLinux(path, distro, mappedDrives)
    if (linux !== null) {
      return linux
    }
    const folded = COMPARISON_FORM.exec(path)
    return folded && folded[1].toLowerCase() === distro ? (folded[2] ?? '/') : null
  }
  const hostWorktreeId = (worktreeId: string): string | null => {
    const key = parseWorkspaceKey(worktreeId)
    if (key?.type === 'folder') {
      return folderIds.has(key.folderWorkspaceId) ? worktreeId : null
    }
    if (key?.type === 'worktree') {
      const mapped = hostWorktreeId(key.worktreeId)
      return mapped === null ? null : `worktree:${mapped}`
    }
    // A folder workspace keeps its id; only its paths move.
    if (folderIds.has(worktreeId)) {
      return worktreeId
    }
    if (!repoIds.has(getRepoIdFromWorktreeId(worktreeId))) {
      return null
    }
    const mapped = rewriteWorktreeIdPath(worktreeId, (path) => hostPath(path) ?? path)
    return mapped === worktreeId ? null : mapped
  }
  return {
    hostWorktreeId,
    hostPath,
    hostDistroPath: (path) =>
      wslMappedDriveOf(path, mappedDrives)?.folder === undefined ? hostPath(path) : null,
    inMovedRoot: (path) =>
      move.scopeRootPaths.some(
        (root) => path === root || path.startsWith(root.endsWith('/') ? root : `${root}/`)
      ),
    hostRoute: {
      executionHostId: move.destinationHostId,
      runtimeEnvironmentId: move.destinationEnvironmentId
    }
  }
}

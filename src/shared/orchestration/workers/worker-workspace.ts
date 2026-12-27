import { isRuntimePathAbsolute } from '../../file-access/cross-platform-path'
import { isPlainRecord } from '../../validation/plain-record'
import { isFolderWorkspaceInstanceId, splitWorktreeIdForFilesystem } from '../../worktree/id'

export type WorkerWorkspace = {
  workspace?: string
  worktreePath?: string
  worktreeName?: string
}

/** Reuse the execution host's resolved path. A folder instance's ID can name the project above its TaskFolder. */
export function workerWorkspace(
  workspace: string | null | undefined,
  effects?: unknown
): WorkerWorkspace {
  if (!workspace) {
    return {}
  }
  const effect: unknown = Array.isArray(effects)
    ? effects.find(
        (item: unknown) => isPlainRecord(item) && item.kind === 'worktree' && item.id === workspace
      )
    : undefined
  const details = isPlainRecord(effect) ? effect : undefined
  const path =
    typeof details?.path === 'string'
      ? details.path
      : isFolderWorkspaceInstanceId(workspace)
        ? undefined
        : splitWorktreeIdForFilesystem(workspace)?.worktreePath
  return {
    workspace,
    worktreePath: path && isRuntimePathAbsolute(path) ? path : undefined,
    worktreeName: typeof details?.name === 'string' ? details.name : undefined
  }
}

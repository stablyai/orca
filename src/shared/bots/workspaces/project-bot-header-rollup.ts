import type { WorktreeStatus } from '../../worktree/row-display/worktree-status-rollup'
import type { Worktree } from '../../worktree/types'
import { isTopLevelBotWorkspace } from './bot-homes'

export type ProjectBotHeaderRollup = {
  status: WorktreeStatus | null
  unread: boolean
  /** Count of hidden Project Bot private worker workspaces currently waiting for permission/input. */
  hiddenWorkerAsks: number
}

/** Selects workspaces whose live status/unread state rolls up onto a Project Bot header:
 *  hidden private worker workspaces (while Hide bot workspaces is on) plus non-archived project
 *  worktrees while the Project header is collapsed. */
export function selectProjectBotHeaderRollupWorktrees<
  W extends Pick<Worktree, 'id' | 'isArchived' | 'isUnread' | 'botOwner'>
>(args: {
  workerWorktrees: readonly W[]
  projectWorktrees: readonly W[]
  collapsed: boolean
  hideBotCreatedWorkspaces: boolean
}): { worktrees: W[]; hiddenWorkerIds: ReadonlySet<string> } {
  const hiddenWorkerIds = new Set<string>()
  const worktrees: W[] = []
  const seen = new Set<string>()
  const add = (wt: W): void => {
    if (wt.isArchived || seen.has(wt.id)) {
      return
    }
    seen.add(wt.id)
    worktrees.push(wt)
  }
  if (args.hideBotCreatedWorkspaces) {
    for (const worker of args.workerWorktrees) {
      if (worker.isArchived || isTopLevelBotWorkspace(worker)) {
        continue
      }
      hiddenWorkerIds.add(worker.id)
      add(worker)
    }
  }
  if (args.collapsed) {
    for (const wt of args.projectWorktrees) {
      add(wt)
    }
  }
  return { worktrees, hiddenWorkerIds }
}

/** Rolls up live statuses, unread flags, and hidden-worker permission asks onto the Project header. */
export function rollUpProjectBotHeaderStatus(args: {
  worktrees: readonly Pick<Worktree, 'id' | 'isUnread'>[]
  statuses: ReadonlyMap<string, WorktreeStatus>
  hiddenWorkerIds: ReadonlySet<string>
}): ProjectBotHeaderRollup {
  let hasPermission = false
  let hasWorking = false
  let hasMonitoring = false
  let hasFailed = false
  let hiddenWorkerAsks = 0
  let unread = false
  for (const wt of args.worktrees) {
    if (wt.isUnread) {
      unread = true
    }
    const status = args.statuses.get(wt.id)
    if (status === 'permission') {
      hasPermission = true
      if (args.hiddenWorkerIds.has(wt.id)) {
        hiddenWorkerAsks += 1
      }
    } else if (status === 'working') {
      hasWorking = true
    } else if (status === 'monitoring') {
      hasMonitoring = true
    } else if (status === 'failed') {
      hasFailed = true
    }
  }
  const status: WorktreeStatus | null = hasPermission
    ? 'permission'
    : hasWorking
      ? 'working'
      : hasMonitoring
        ? 'monitoring'
        : hasFailed
          ? 'failed'
          : null
  return { status, unread, hiddenWorkerAsks }
}

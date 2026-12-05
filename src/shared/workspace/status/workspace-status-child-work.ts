import type { WorkspaceStatus, WorkspaceStatusDefinition, Worktree } from '../../worktree/types'
import { getWorkspaceStatus } from './workspace-statuses'

const DONE_STATUS_ID: WorkspaceStatus = 'completed'
const IN_PROGRESS_STATUS_ID: WorkspaceStatus = 'in-progress'

/** Work starting in a child reopens a Done ancestor, so the family is listed together in In progress.
 *  Null: leave the ancestor as it is (not Done, or the host has no In progress column). */
export function ancestorStatusAfterChildWorkStarts(
  ancestor: Pick<Worktree, 'workspaceStatus'>,
  statuses: readonly WorkspaceStatusDefinition[]
): WorkspaceStatus | null {
  if (getWorkspaceStatus(ancestor, statuses) !== DONE_STATUS_ID) {
    return null
  }
  return statuses.some((status) => status.id === IN_PROGRESS_STATUS_ID)
    ? IN_PROGRESS_STATUS_ID
    : null
}

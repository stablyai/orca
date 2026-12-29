import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { DiffComment } from '../../file-review/diff-comment-types'

/** A workspace's saved review notes, sent to every window in the order main saved it. */
export type WorktreeDiffCommentsChange = {
  worktreeId: string
  hostId: ExecutionHostId
  diffComments: DiffComment[]
}

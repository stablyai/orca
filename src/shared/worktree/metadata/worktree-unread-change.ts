import type { ExecutionHostId } from '../../execution-host/execution-host'

/** A workspace's saved unread flag, sent to every window in the order main saved it. */
export type WorktreeUnreadChange = {
  worktreeId: string
  hostId: ExecutionHostId
  isUnread: boolean
}

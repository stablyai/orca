// What waits for the owner, counted by the fields that name an entry's source, so a badge reads this instead
// of every open entry with its body.
import type { OwnerInboxEntry } from './owner-inbox-entry'

/** The fields of an entry that name its source: its workspace and its session, or its pane when it has no session. */
export type OwnerInboxSourceFields = Pick<
  OwnerInboxEntry,
  'worktreeId' | 'paneKey' | 'orcaSessionId'
>

export type OwnerInboxOpenCount = OwnerInboxSourceFields & { count: number }

/** What `inbox.owner.counts` answers with: the open entries per source fields. */
export type OwnerInboxOpenCounts = {
  groups: OwnerInboxOpenCount[]
}

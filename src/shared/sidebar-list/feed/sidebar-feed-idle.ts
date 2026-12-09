import type { WorkspaceActivityFacts } from '../feed-facts/workspace-activity-facts'
import type { SidebarFeedWindowExtras } from '../sidebar-feed-extras'
import { workspaceIdleMs } from '../../workspace-view/inactive-workspace-visibility'
import {
  getWorktreeHostIdentity,
  type HostScopedWorktreeKey
} from '../../worktree/host-qualified-identity'
import type { Worktree } from '../../worktree/types'

type FeedRows = { readonly worktrees: readonly Worktree[] }

/** Live activity times while the recency hold keeps older ones for ordering; none while nothing is held. */
export function liveActivityWhileHeld(
  live: FeedRows,
  held: FeedRows
): ReadonlyMap<HostScopedWorktreeKey, number> | undefined {
  if (held === live) {
    return undefined
  }
  return new Map(
    live.worktrees.map((worktree) => [getWorktreeHostIdentity(worktree), worktree.lastActivityAt])
  )
}

/** "Hide inactive"'s idle time for a feed row; without the window's clock every row is kept. */
export function feedRowIdleMs(
  worktree: Worktree,
  extras: SidebarFeedWindowExtras,
  activity: ReadonlyMap<HostScopedWorktreeKey, WorkspaceActivityFacts>
): number | null {
  if (extras.inactiveWorkspaceNow === undefined) {
    return null
  }
  const identity = getWorktreeHostIdentity(worktree)
  return workspaceIdleMs({
    lastActiveAt: extras.liveLastActivityAtByIdentity?.get(identity) ?? worktree.lastActivityAt,
    // Visits are keyed by host identity; bare ids are older sessions' keys.
    lastVisitedAt:
      extras.lastVisitedAtByWorktreeId?.[identity] ??
      extras.lastVisitedAtByWorktreeId?.[worktree.id],
    // Pinning keeps a workspace in view, so it counts as in use.
    inUse:
      worktree.isPinned ||
      worktree.id === extras.activeWorktreeId ||
      extras.worktreeIdsWithUnfinishedAgent?.has(worktree.id) === true ||
      Boolean(activity.get(identity)?.agent),
    now: extras.inactiveWorkspaceNow
  })
}

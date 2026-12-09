import type { HostScopedWorktreeKey } from '../worktree/host-qualified-identity'
import type {
  ImportedWorktreesCardCandidate,
  NewExternalWorktreesInboxCandidate
} from './row-types'

/** What a reader adds over the inputs: the desktop window's transient reveals and cards, and either side's Bots listing. */
export type SidebarFeedWindowExtras = {
  forcedVisibleWorktreeIds?: readonly string[]
  /** The clock "Hide inactive" measures from; absent keeps every row. */
  inactiveWorkspaceNow?: number
  /** This window's visits, which count as activity for "Hide inactive". */
  lastVisitedAtByWorktreeId?: Readonly<Record<string, number>>
  /** The workspace on screen, never swept as inactive. */
  activeWorktreeId?: string | null
  /** Workspaces whose agent has not finished, kept however stale its status is. */
  worktreeIdsWithUnfinishedAgent?: ReadonlySet<string>
  /** Live activity times while the recency hold keeps older ones for ordering. */
  liveLastActivityAtByIdentity?: ReadonlyMap<HostScopedWorktreeKey, number>
  /** Host identities a Bots section lists instead of their project; see withoutBotListedWorktrees. */
  botListedWorktreeIdentities?: ReadonlySet<string>
  importedWorktreesByRepo?: ReadonlyMap<string, ImportedWorktreesCardCandidate>
  newExternalWorktreesInboxByRepo?: ReadonlyMap<string, NewExternalWorktreesInboxCandidate>
}

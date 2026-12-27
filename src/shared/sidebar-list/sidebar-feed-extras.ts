import type {
  ImportedWorktreesCardCandidate,
  NewExternalWorktreesInboxCandidate
} from './row-types'
import type { WindowOwnershipLookup } from '../window-ownership/window-ownership-lookup'
import type { RelayedWslCopies } from '../remote-runtime/relay/relayed-wsl-listed-copies'
import type { ProjectWindowScope } from './project-window-scope'
import type { Worktree } from '../worktree/types'

export type SidebarProjectStatusFilter = {
  repoIds: ReadonlySet<string>
  accepts: (worktree: Worktree) => boolean
}

/** What a reader adds over the inputs: the desktop window's transient reveals and cards, and either side's Bots listing. */
export type SidebarFeedWindowExtras = {
  /** From rankSidebarFeedDoneLane, held like the rank it is planned with. */
  doneLaneOrder?: readonly string[]
  projectStatusFilter?: SidebarProjectStatusFilter
  forcedVisibleWorktreeIds?: readonly string[]
  /** Host identities a Bots section lists instead of their project; see withoutBotListedWorktrees. */
  botListedWorktreeIdentities?: ReadonlySet<string>
  relayedWslCopies?: RelayedWslCopies
  importedWorktreesByRepo?: ReadonlyMap<string, ImportedWorktreesCardCandidate>
  newExternalWorktreesInboxByRepo?: ReadonlyMap<string, NewExternalWorktreesInboxCandidate>
  /** Fixed project-window membership scope; replaces repo/host filters using window ownership's lineage-root rule. */
  projectWindowScope?: ProjectWindowScope
  /** Foreign-owned workspaces never read as asleep in this window, and drop off when hidePoppedOutWorkspaces is on. */
  windowOwnership?: WindowOwnershipLookup
  thisWindowKey?: string
  /** Main-window-only filter: hide workspaces and folder workspaces owned by another window. */
  hidePoppedOutWorkspaces?: boolean
}

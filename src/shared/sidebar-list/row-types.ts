import type { WorktreeLineageSource } from './worktree-lineage-range'
import type { WorktreeOccurrence } from './lineage/worktree-occurrence-plan'
import type { FolderWorkspace } from '../folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../project/groups/project-group-types'
import type { Repo } from '../repository/repo-types'
import type { DetectedWorktree, WorkspaceStatus, Worktree } from '../worktree/types'
import type { ExecutionHostId } from '../execution-host/execution-host'
import type { PRGroupKey } from '../workspace-view/workspace-pr-groups'

/** A child workspace on its own host: worktree IDs can repeat across paired hosts. */
export type LineageChildRef = { readonly id: string; readonly hostId: ExecutionHostId }

export type WorktreeGroupBy = 'none' | 'workspace-status' | 'repo' | 'pr-status'
/** A row's own registration of its repo; the same repo id can be registered on several hosts. */
export type RepoOfWorktree = (worktree: Worktree) => Repo | undefined
export type PinnedWorktreeDisplayPolicy = 'single-location' | 'duplicate-in-groups'

export function getPinnedWorktreeDisplayPolicy(
  settings?: { showPinnedWorktreesInGroups?: boolean } | null
): PinnedWorktreeDisplayPolicy {
  return settings?.showPinnedWorktreesInGroups === true ? 'duplicate-in-groups' : 'single-location'
}

/** Which glyph a group header draws; each client maps it to its own icon and tone. */
export type SidebarHeaderIcon =
  | { kind: 'pinned' }
  | { kind: 'all' }
  | { kind: 'project' }
  | { kind: 'pr-status'; prGroup: PRGroupKey }
  | { kind: 'workspace-status'; status: WorkspaceStatus }
  | { kind: 'other-windows' }

/** A worktree's PR lane, read by each client from its own PR facts. */
export type SidebarPRGroupReader = (worktree: Worktree) => PRGroupKey

export type GroupHeaderRow = {
  type: 'header'
  collapseKey?: string
  key: string
  /** Data label (project, project group, status); absent when the client names the header from its icon. */
  label?: string
  count: number
  icon: SidebarHeaderIcon
  repo?: Repo
  /** Set when a merged project's icon comes from another checkout than `repo`, maybe one the filters hide. */
  iconRepo?: Repo
  projectGroup?: ProjectGroup | { id: null; name: 'Ungrouped'; tabOrder: number }
  projectGroupDepth?: number
  hostId?: ExecutionHostId
  /** A project checked out on several hosts: each host's own registration, one header per host section. */
  hostRepos?: ReadonlyMap<ExecutionHostId, Repo>
  /** On a host copy: the project's anchor registration, which project order keys on; `repo` is this host's. */
  anchorRepo?: Repo
  /** An earlier host section already drew this header; order and drag key on that first copy. */
  repeated?: true
  hostWorktreeCounts?: ReadonlyMap<ExecutionHostId, number>
  hostWorktreeIds?: ReadonlyMap<ExecutionHostId, readonly string[]>
  worktreeIds?: readonly string[]
}

export type WorktreeRow = {
  occurrence?: WorktreeOccurrence<Worktree>
  type: 'item'
  rowKey: string
  sectionKey: string
  worktree: Worktree
  repo: Repo | undefined
  depth: number
  groupDepth: number
  isLastLineageChild: boolean
  lineageChildCount: number
  lineageChildRefs?: readonly LineageChildRef[]
  lineageGroupKey?: string
  lineageCollapsed?: boolean
  /** Every workspace nested under this one, collapsed or not; host-qualified. */
  lineageDescendantIdentities?: WorktreeLineageSource
  hostContextLabel?: string
  showProjectName?: boolean
}

export type ImportedWorktreesCardCandidate = {
  repo: Repo
  hiddenWorktrees: DetectedWorktree[]
}

export type ImportedWorktreesCardRow = {
  type: 'imported-worktrees-card'
  key: string
  /** Set only when the row's project, or this line's host, needs naming among several hosts. */
  hostContextLabel?: string
  hostContextHostId?: ExecutionHostId
} & (
  | { placement: 'repo-group'; repo: Repo; hiddenWorktrees: DetectedWorktree[] }
  // Outside project grouping no header owns a project, so one line covers a host's projects.
  | {
      placement: 'all-projects'
      hostId: ExecutionHostId
      projects: ImportedWorktreesCardCandidate[]
    }
)

export type NewExternalWorktreesInboxCandidate = {
  repo: Repo
  inboxWorktrees: DetectedWorktree[]
}

export type NewExternalWorktreesInboxRow = {
  type: 'new-external-worktrees-inbox'
  key: string
  repo: Repo
  inboxWorktrees: DetectedWorktree[]
  /** Set only when the row's project is checked out on more than one host. */
  hostContextLabel?: string
  hostContextHostId?: ExecutionHostId
}

export type PendingCreationRow = {
  type: 'pending-creation'
  key: string
  creationId: string
  repo: Repo | undefined
}

export type FolderWorkspaceRow = {
  lineageDescendantIdentities?: WorktreeLineageSource
  type: 'folder-workspace'
  key: string
  pinnedRowKey?: string
  folderWorkspace: FolderWorkspace
  projectGroup: ProjectGroup
  depth: number
  groupDepth: number
  hostContextLabel?: string
  /** Workspaces nested under this folder; set only when it has any. */
  lineageChildCount?: number
  lineageChildRefs?: readonly LineageChildRef[]
  lineageGroupKey?: string
  lineageCollapsed?: boolean
}

export type ProjectWindowMarkerWorktreeRef = {
  readonly worktreeId: string
  readonly hostId: ExecutionHostId
}

/** A popped-out project collapsed to one clickable row with aggregate status and its window label. */
export type ProjectWindowMarkerRow = {
  type: 'project-window-marker'
  key: string
  windowKey: string
  windowNumber: number
  hostId: ExecutionHostId
  repoId: string
  repo: Repo | undefined
  label: string
  projectGroupDepth?: number
  hostContextLabel?: string
  /** Visible member workspaces owned by this project window (post-filter, for aggregate status). */
  worktreeRefs: readonly ProjectWindowMarkerWorktreeRef[]
}

/** The project tree's section lines: a project's Chats (its hidden main checkout's agents), the label over
 * its worktrees, its "+ chat / + worktree" line, or a folder group's Chats label.
 * Only the desktop window adds them, after planning; the phone and feed never see them. */
export type ProjectChatsRow = {
  type: 'project-chats'
  key: string
  /** The owning header's project-group depth, so the row indents with it. */
  groupDepth: number
} & (
  | {
      section: 'chats' | 'worktrees' | 'actions'
      repo: Repo
      /** This host's main checkout (a folder project's folder); null until it loads, when "+ chat" creates a workspace instead. */
      mainWorktree: Worktree | null
      /** Chats only: the main checkouts it lists, one per host copy an all-hosts header covers. */
      chatSources?: readonly Worktree[]
      /** The header's rows all sit on its repo's host, so "+ worktree" may pin that host. */
      pinHost: boolean
    }
  | { section: 'group-chats'; projectGroup: ProjectGroup }
)

/** Stable create/repo identity only: subscribing to full progress records would rebuild the list on phase/loader churn. */
export type PendingCreationRef = { creationId: string; repoId: string }

export type Row =
  | GroupHeaderRow
  | WorktreeRow
  | ImportedWorktreesCardRow
  | NewExternalWorktreesInboxRow
  | PendingCreationRow
  | FolderWorkspaceRow
  | ProjectWindowMarkerRow
  | ProjectChatsRow

/** The registration a project header reorders by, or none for a repeated copy. */
export function getHeaderDragRepo(row: GroupHeaderRow): Repo | undefined {
  return row.repeated ? undefined : (row.anchorRepo ?? row.repo)
}

/** A project header whose rows all sit on its own repo's host; one spanning hosts still lists them in hostRepos.
 * A header with no rows is not one: its repo is whichever registration repoMap kept, not proof of a host. */
export function isSingleHostProjectHeader(row: GroupHeaderRow): boolean {
  return (
    row.repo !== undefined &&
    row.hostRepos === undefined &&
    (row.hostId !== undefined || row.count > 0)
  )
}

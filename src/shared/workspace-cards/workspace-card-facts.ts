/** Fact model major; minors only add fields, and a missing path reads as `null`. */
export const WORKSPACE_CARD_FACTS_VERSION = 1

export type WorkspaceCardStyle = 'classic' | 'compact' | 'new' | 'v2'

/** The person's card property toggles (Show properties), keyed for expressions. */
export type WorkspaceCardShowOptions = {
  status: boolean
  unread: boolean
  ci: boolean
  branch: boolean
  issue: boolean
  linearIssue: boolean
  jiraIssue: boolean
  pr: boolean
  automation: boolean
  cli: boolean
  comment: boolean
  ports: boolean
  inlineAgents: boolean
  host: boolean
}

/** What a card template can read about one workspace. Host-neutral: SSH and server workspaces
 *  report through `host`, and folder workspaces have `kind: 'folder'` with git facts empty. */
export type WorkspaceCardFacts = {
  ws: {
    id: string
    /** The stored name. */
    name: string
    /** The name the card shows (the new style may derive it from a linked issue or PR). */
    title: string
    kind: 'git' | 'folder'
    /** A thread without a project; its folder is named by ID, so the path says nothing useful. */
    isThread: boolean
    path: string
    /** Short branch name; empty for folders and detached HEADs. */
    branch: string
    /** Branch, or the folder path where project groups show it; null when neither applies. */
    identity: string | null
    isMain: boolean
    isSparse: boolean
    detachedHead: boolean
    isPinned: boolean
    isUnread: boolean
    isDeleting: boolean
    /** The title is being edited inline. */
    isRenaming: boolean
    hasRenameError: boolean
    removalError: string | null
    comment: string
  }
  repo: { id: string; name: string; ssh: boolean } | null
  host: {
    kind: 'local' | 'ssh' | 'runtime'
    /** The host label the list shows beside cards from another host, if any. */
    contextLabel: string | null
    runtimeDisconnected: boolean
  }
  git: {
    /** `merge`, `rebase`, `cherry-pick`, `revert` or `unknown` while one is in progress. */
    conflictOperation: string | null
    remoteBranchConflict: { remote: string; branch: string } | null
    cacheTimerActive: boolean
  }
  review: {
    provider: string
    number: number
    title: string
    state: string | null
    /** Combined check status: `success`, `failure`, `pending` or `neutral`. */
    status: string | null
    url: string | null
  } | null
  checks: { total: number; passing: number; failing: number; pending: number }
  links: {
    /** Linked issues, pull requests and other attachments. */
    count: number
    /** Linked non-review items (issues) that stay in Line 2 when PRs live on Line 1. */
    nonReviewCount?: number
    /** True when a linked review attachment or detected PR/MR is present for TitlePrSlot. */
    hasReview?: boolean
    /** A GitHub or GitLab issue is linked. */
    issue: boolean
    linearIssue: boolean
    jiraIssue: boolean
  }
  /** `bot`: a bot made or owns this workspace. */
  provenance: { automation: boolean; cli: boolean; bot: boolean }
  ports: { count: number }
  agents?: { count: number }
  lineage: { childCount: number; collapsed: boolean; toggleable: boolean }
  place: {
    isActive: boolean
    inPinnedSection: boolean
    hideRepoBadge: boolean
    showProjectName: boolean
    /** List-supplied eligibility: ungrouped list with 2+ projects. */
    showProjectNameBadge?: boolean
    /** Read-only list of related workspaces (no rename, drag or menu). */
    affiliateList: boolean
    /** The delete modifier is held over a card that may be deleted. */
    deleteQuickAction: boolean
    /** A one-line row under a bot, which names its project at the row's end. */
    compactLine: boolean
    /** Unified sidebar: this card has rows of its own under its agents. */
    listsThreads?: boolean
    /** Unified sidebar: this card is one open tab of a thread nobody named. */
    tab?: boolean
    /** A line on another paired server than its bot's: that server's name, in place of the host mark. */
    lineHostLabel: string | null
    /** Non-null when this row is a marker pointing at another window owning the workspace. */
    windowMarkerLabel?: string | null
    /** Compact tree: this row stands for its whole project, which has no other workspace. */
    projectRow?: boolean
  }
  options: {
    style: WorkspaceCardStyle
    /** Compact tree: the `v2` card on one line. */
    tree?: boolean
    show: WorkspaceCardShowOptions
    /** Card display's "Details row": the new style draws its row under the name only when on. */
    detailsRow: boolean
    /** Card display's "Project badge": Minimal and PR focused draw the repo mark on cards unless off. */
    projectBadge?: boolean
    /** Card display's "Project name": Minimal and PR focused draw the project badge on line 2 unless off. */
    projectName?: boolean
    agentRows: 'full' | 'compact'
  }
  env: { projectGroups: boolean }
}

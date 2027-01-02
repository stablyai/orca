export type GitHubCreateIssueFields = {
  labels?: string[]
  assignees?: string[]
}

export type GitHubCreateIssueResult =
  | {
      ok: true
      number: number
      url: string
      bodySaveWarning?: string
      /** Requested names missing from the issue GitHub created; older hosts omit it. */
      notApplied?: GitHubCreateIssueFields
    }
  | { ok: false; error: string }

export const GITHUB_ISSUE_CLOSE_REASONS = ['completed', 'not_planned', 'duplicate'] as const
export type GitHubIssueCloseReason = (typeof GITHUB_ISSUE_CLOSE_REASONS)[number]

export type GitHubDescriptionEdit = {
  /** The text the body edit started from, so what others wrote since is kept; older hosts drop it. */
  baseBody?: string
  /** Earlier saves of this edit that failed, though GitHub may hold one of them. */
  unconfirmedBodies?: string[]
}

export type GitHubIssueUpdate = GitHubDescriptionEdit & {
  state?: 'open' | 'closed'
  stateReason?: GitHubIssueCloseReason
  duplicateOf?: number
  title?: string
  // REST supports body edits that gh issue edit does not consistently cover.
  body?: string
  addLabels?: string[]
  removeLabels?: string[]
  addAssignees?: string[]
  removeAssignees?: string[]
}

export type GitHubDescriptionSaved = {
  bodyImageUrls?: Record<string, string>
  /** The saved text, when it also holds what others wrote. */
  body?: string
}

export type GitHubDescriptionNotSaved = {
  /** The body never left for GitHub, so a retry need not allow for it; older hosts omit it. */
  bodyNotSent?: true
}

export type GitHubIssueUpdateResult =
  | ({ ok: true } & GitHubDescriptionSaved)
  | ({ ok: false; error: string } & GitHubDescriptionNotSaved)

export type GitHubPullRequestStateUpdate = {
  state: 'open' | 'closed'
}

export type LinearIssueUpdate = {
  stateId?: string
  title?: string
  description?: string
  /** The text the description edit started from, so what others wrote since is kept; older hosts drop it. */
  baseDescription?: string
  /** Earlier saves of this edit that nobody confirmed, though Linear may hold one of them. */
  unconfirmedDescriptions?: string[]
  assigneeId?: string | null
  estimate?: number | null
  priority?: number
  dueDate?: string | null
  /** Replaces every label; hosts that know the two fields below use them instead. */
  labelIds?: string[]
  addedLabelIds?: string[]
  removedLabelIds?: string[]
  projectId?: string | null
  parentId?: string | null
}

import type { LinearProjectSummary } from './project-types'

export type LinearIssue = {
  id: string
  workspaceId?: string
  workspaceName?: string
  identifier: string
  title: string
  branchName?: string
  description?: string
  descriptionImageUrls?: Record<string, string>
  url: string
  state: {
    name: string
    type: string
    color: string
  }
  team: {
    id: string
    name: string
    key: string
  }
  project?: LinearProjectSummary
  /** Undefined on hosts that do not return cycle information. */
  cycle?: { id: string; number: number; name?: string | null } | null
  /** Display order matches labels. labelIds is the complete set for writes. */
  labelNodeIds?: string[]
  subIssues?: LinearIssueChildSummary[]
  labels: string[]
  labelIds: string[]
  assignee?: {
    id: string
    displayName: string
    avatarUrl?: string
  }
  estimate?: number | null
  priority: number
  dueDate?: string | null
  /** Older hosts omit it. */
  createdAt?: string
  updatedAt: string
}

// `duplicate` is Linear's native state type for issues marked as duplicates.
export const LINEAR_CLOSED_STATE_TYPES: readonly string[] = ['completed', 'canceled', 'duplicate']

export type LinearIssueChildSummary = {
  id: string
  identifier: string
  title: string
  url: string
  state?: LinearIssue['state']
}

export type LinearComment = {
  id: string
  body: string
  createdAt: string
  user?: {
    displayName: string
    avatarUrl?: string
  }
}

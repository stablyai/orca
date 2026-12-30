/**
 * Local patch (item 188): shared shapes for the built-in Matter task source.
 * Read-only in stage 1 (S1); write-back lives in stage 2 (S2).
 */

export type MatterIssueStateGroup = 'open' | 'closed'

const CLOSED_MATTER_STATUSES = new Set(['done', 'canceled', 'cancelled', 'duplicate', 'closed'])

export function isMatterStatusClosed(status: string): boolean {
  return CLOSED_MATTER_STATUSES.has(status.trim().toLowerCase())
}

export type MatterViewer = {
  id: string
  name: string
  email?: string | null
}

export type MatterConnectionStatus = {
  connected: boolean
  baseUrl: string | null
  workspaceId: string | null
  workspaceName: string | null
  viewer: MatterViewer | null
  credentialError?: string
}

export type MatterProject = {
  id: string
  workspaceId: string
  key: string
  title: string
  status: string
  priority?: string
  leadId?: string
  memberIds?: string[]
  labels?: string[]
  startDate?: string
  targetDate?: string
  updatedAt?: number
}

export type MatterIssue = {
  id: string
  workspaceId: string
  projectId?: string
  teamId?: string
  parentId?: string
  title: string
  /** Raw Matter workflow status (backlog/todo/in_progress/in_review/done/canceled/duplicate). */
  status: string
  state: MatterIssueStateGroup
  issueType: string
  kind?: string
  priority?: string
  areas: string[]
  labels: string[]
  milestone?: string
  milestoneId?: string
  startDate?: string
  dueDate?: string
  assignees: string[]
  /** Member display names resolved when the host could read the member directory. */
  assigneeNames?: string[]
  md?: string
  rev: number
  contentRev: number
  url: string
  createdAt: number
  updatedAt: number
}

export type MatterIssueActivityItem = {
  id: string
  kind: string
  eventType: string
  seq: number
  actorId: string
  actorName?: string
  at: number
  body?: string | null
}

export type MatterIssueActivityPage = {
  items: MatterIssueActivityItem[]
  nextBeforeSeq?: number
}

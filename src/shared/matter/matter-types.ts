/**
 * Local patch (item 188): shared shapes for the built-in Matter task source.
 * Stage 1 (S1) read paths; stage 2 (S2) adds write-back through the Matter issue mutations.
 */

export type MatterIssueStateGroup = 'open' | 'closed'

/** Matter workflow statuses (packages/storage/vocab ISSUE_STATUSES). */
export const MATTER_ISSUE_STATUSES = [
  'backlog',
  'todo',
  'in_progress',
  'in_review',
  'done',
  'canceled',
  'duplicate'
] as const

/** Matter issue types (packages/storage/vocab ISSUE_TYPES). */
export const MATTER_ISSUE_TYPES = ['feature', 'bug', 'task'] as const

/** Matter issue priorities (packages/storage/vocab ISSUE_PRIORITIES). */
export const MATTER_ISSUE_PRIORITIES = ['p0', 'p1', 'p2', 'p3', 'none'] as const

export type MatterMember = {
  id: string
  name: string
  email?: string | null
}

const CLOSED_MATTER_STATUSES = new Set(['done', 'canceled', 'cancelled', 'duplicate', 'closed'])

export function isMatterStatusClosed(status: string): boolean {
  return CLOSED_MATTER_STATUSES.has(status.trim().toLowerCase())
}

export type MatterIssueStatus = (typeof MATTER_ISSUE_STATUSES)[number]

export function isMatterIssueStatus(value: unknown): value is MatterIssueStatus {
  return typeof value === 'string' && MATTER_ISSUE_STATUSES.some((candidate) => candidate === value)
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

import type { LinearErrorCode } from './agent-access'
import type {
  LinearCollectionMeta,
  LinearIssueRelation,
  LinearIssueSummary,
  LinearWorkspaceCandidate
} from './agent-result-types'

export type LinearMcpIssueListRequest = {
  team?: string
  cycle?: string
  label?: string
  limit?: number
  query?: string
  state?: string
  cursor?: string
  orderBy?: 'createdAt' | 'updatedAt'
  project?: string
  release?: string
  assignee?: string
  delegate?: string
  parentId?: string
  priority?: number
  createdAt?: string
  updatedAt?: string
  includeArchived?: boolean
  relations?: boolean
  workspaceId?: (string & {}) | 'all'
}

export type LinearMcpIssueListResult = {
  issues: (LinearIssueSummary & {
    workspace: LinearWorkspaceCandidate
    // Present only when the request set relations.
    relations?: LinearIssueRelation[]
    relationsMeta?: LinearCollectionMeta
  })[]
  // Older hosts omit truncated; fall back to metadata rather than assume completeness.
  truncated?: boolean
  meta: {
    // null when the caller set no --limit, i.e. every matching issue was read.
    limit: number | null
    returned: number
    hasMore: boolean
    nextCursor?: string
    orderBy: 'createdAt' | 'updatedAt'
    workspaceId?: (string & {}) | 'all'
    partial: boolean
    workspaceErrors: {
      workspace: LinearWorkspaceCandidate
      code: LinearErrorCode
      message: string
    }[]
  }
}

import type {
  MatterConnectionStatus,
  MatterIssue,
  MatterIssueActivityPage,
  MatterMember,
  MatterProject
} from '../../matter/matter-types'

export type MatterConnectResult =
  | { ok: true; status: MatterConnectionStatus; viewer: { id: string; name: string } }
  | { ok: false; error: string; errorCode?: string }

export type MatterIssueListResult =
  | { ok: true; issues: MatterIssue[]; hasMore: boolean; nextCursor: string | null }
  | { ok: false; error: string; errorCode?: string }

export type MatterIssueDetailResult =
  | { ok: true; issue: MatterIssue; activity: MatterIssueActivityPage }
  | { ok: false; error: string; errorCode?: string }

export type MatterProjectListResult =
  | { ok: true; projects: MatterProject[] }
  | { ok: false; error: string; errorCode?: string }

export type MatterMemberListResult =
  | { ok: true; members: MatterMember[] }
  | { ok: false; error: string; errorCode?: string }

export type MatterIssueMutationResult =
  | { ok: true; issue: MatterIssue }
  | { ok: false; error: string; errorCode?: string }

export type MatterRpcResults = {
  'matter.status': MatterConnectionStatus
  'matter.testConnection': MatterConnectResult
  'matter.clear': { ok: true }
  'matter.listIssues': MatterIssueListResult
  'matter.getIssue': MatterIssueDetailResult
  'matter.getIssueActivity': MatterIssueActivityPage | null
  'matter.listProjects': MatterProjectListResult
  'matter.listMembers': MatterMemberListResult
  'matter.createIssue': MatterIssueMutationResult
  'matter.updateIssue': MatterIssueMutationResult
  'matter.updateContent': MatterIssueMutationResult
  'matter.setStatus': MatterIssueMutationResult
  'matter.setAssignees': MatterIssueMutationResult
}

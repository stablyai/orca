import type { LinearComment, LinearIssue } from '../../linear/issue-types'
import type { LinearMcpIssueListResult } from '../../linear/mcp-issue-list'
import type {
  LinearCustomViewSummary,
  LinearProjectDetail,
  LinearProjectSummary
} from '../../linear/project-types'
import type {
  LinearCollectionResult,
  LinearConnectionStatus,
  LinearLabel,
  LinearMember,
  LinearTeam,
  LinearViewer,
  LinearWorkflowState,
  LinearWorkspace
} from '../../linear/workspace-types'

export type LinearConnectResult =
  | { ok: true; viewer: LinearViewer; workspace?: LinearWorkspace }
  | { ok: false; error: string }
export type LinearCreateIssueResult =
  | { ok: true; id: string; identifier: string; title: string; url: string }
  | { ok: false; error: string }
export type LinearCreateProjectResult =
  | { ok: true; project: LinearProjectDetail }
  | { ok: false; error: string }
export type LinearMutationResult = { ok: true } | { ok: false; error: string }
export type LinearCommentResult = { ok: true; id: string } | { ok: false; error: string }

export type LinearRpcResults = {
  'linear.addIssueComment': LinearCommentResult
  'linear.chooseConnection': LinearConnectionStatus
  'linear.connect': LinearConnectResult
  'linear.createIssue': LinearCreateIssueResult
  'linear.createProject': LinearCreateProjectResult
  'linear.disconnect': { ok: true }
  'linear.getCustomView': LinearCustomViewSummary | null
  'linear.getIssue': LinearIssue | null
  'linear.getProject': LinearProjectDetail | null
  'linear.issueComments': LinearComment[]
  'linear.listCustomViewIssues': LinearCollectionResult<LinearIssue>
  'linear.listCustomViewProjects': LinearCollectionResult<LinearProjectSummary>
  'linear.listCustomViews': LinearCollectionResult<LinearCustomViewSummary>
  'linear.listIssues': LinearCollectionResult<LinearIssue> | LinearMcpIssueListResult
  'linear.listProjectIssues': LinearCollectionResult<LinearIssue>
  'linear.listProjects': LinearCollectionResult<LinearProjectSummary>
  'linear.listTeams': LinearTeam[]
  'linear.searchIssues': LinearIssue[]
  'linear.selectWorkspace': LinearConnectionStatus
  'linear.status': LinearConnectionStatus
  'linear.teamLabels': LinearLabel[]
  'linear.teamMembers': LinearMember[]
  'linear.teamStates': LinearWorkflowState[]
  'linear.testConnection': LinearConnectResult
  'linear.updateIssue': LinearMutationResult
}

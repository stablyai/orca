import type { LinearCommentDeleteResult, LinearCommentEditResult } from '../../linear/agent-access'
import type {
  LinearAttachResult,
  LinearCommentAddResult,
  LinearCreateResult,
  LinearIssueContextResult,
  LinearIssueListResult,
  LinearIssueRelation,
  LinearIssueTaskUpdateResult,
  LinearProjectListResult,
  LinearSaveIssueResult,
  LinearSearchResult,
  LinearStatusSetResult,
  LinearTeamLabelsResult,
  LinearTeamListResult,
  LinearTeamMembersResult,
  LinearTeamStatesResult
} from '../../linear/agent-result-types'
import type { LinearIssueRelationWriteResult } from '../../linear/issue-relation-write'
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
import type { MayLack } from '../older-host-reply'

/** A host older than the multi-workspace registry leaves out `workspace`. */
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

type LinearContextMeta = LinearIssueContextResult['meta']
type LinearContextRequest = LinearContextMeta['requested']

/** Hosts before v1.4.150 leave out which way a relation points, and that activity was asked for. */
type LinearIssueContextAnswer = Omit<LinearIssueContextResult, 'relations' | 'meta'> & {
  relations?: MayLack<LinearIssueRelation, 'direction' | 'relationship'>[]
  meta: Omit<LinearContextMeta, 'requested'> & {
    requested: Omit<LinearContextRequest, 'include'> & {
      include: MayLack<LinearContextRequest['include'], 'activity'>
    }
  }
}

export type LinearRpcResults = {
  'linear.addIssueComment': LinearCommentResult
  'linear.agentIssueList': LinearIssueListResult
  'linear.agentProjectList': LinearProjectListResult
  'linear.agentSearchIssues': LinearSearchResult
  'linear.agentTeamLabels': LinearTeamLabelsResult
  'linear.agentTeamList': LinearTeamListResult
  'linear.agentTeamMembers': LinearTeamMembersResult
  'linear.agentTeamStates': LinearTeamStatesResult
  'linear.chooseConnection': LinearConnectionStatus
  'linear.commentDelete': LinearCommentDeleteResult
  'linear.commentEdit': LinearCommentEditResult
  'linear.connect': LinearConnectResult
  'linear.createIssue': LinearCreateIssueResult
  'linear.createProject': LinearCreateProjectResult
  'linear.disconnect': { ok: true }
  'linear.getCustomView': LinearCustomViewSummary | null
  'linear.getIssue': LinearIssue | null
  'linear.getProject': LinearProjectDetail | null
  'linear.issueAddComment': LinearCommentAddResult
  'linear.issueAttachLink': LinearAttachResult
  'linear.issueComments': LinearComment[]
  'linear.issueContext': LinearIssueContextAnswer
  'linear.issueCreate': LinearCreateResult
  'linear.issueRelationWrite': LinearIssueRelationWriteResult
  'linear.issueSetState': LinearStatusSetResult
  'linear.issueUpdateTask': LinearIssueTaskUpdateResult
  'linear.listCustomViewIssues': LinearCollectionResult<LinearIssue>
  'linear.listCustomViewProjects': LinearCollectionResult<LinearProjectSummary>
  'linear.listCustomViews': LinearCollectionResult<LinearCustomViewSummary>
  'linear.listIssues': LinearCollectionResult<LinearIssue> | LinearMcpIssueListResult
  'linear.listProjectIssues': LinearCollectionResult<LinearIssue>
  'linear.listProjects': LinearCollectionResult<LinearProjectSummary>
  'linear.listTeams': LinearTeam[]
  'linear.mcpListIssues': LinearMcpIssueListResult
  'linear.saveIssue': LinearSaveIssueResult
  'linear.searchIssues': LinearIssue[]
  'linear.selectWorkspace': LinearConnectionStatus
  'linear.status': LinearConnectionStatus
  'linear.teamLabels': LinearLabel[]
  'linear.teamMembers': LinearMember[]
  'linear.teamStates': LinearWorkflowState[]
  'linear.testConnection': LinearConnectResult
  'linear.updateIssue': LinearMutationResult
}

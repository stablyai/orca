import type { JiraFavouriteFilterList } from '../../jira/jira-favourite-filters'
import type { JiraIssueSummaryGenerationResult } from '../../jira/jira-issue-summary-generation'
import type {
  JiraCollectionResult,
  JiraComment,
  JiraConnectionStatus,
  JiraCreateField,
  JiraCreateIssueResult,
  JiraIssue,
  JiraIssueType,
  JiraMutationResult,
  JiraPriority,
  JiraProject,
  JiraProjectStatusOrder,
  JiraTransition,
  JiraUser,
  JiraViewer
} from '../../jira/jira-types'

export type JiraConnectResult = { ok: true; viewer: JiraViewer } | { ok: false; error: string }
export type JiraCommentResult = { ok: true; id: string } | { ok: false; error: string }

export type JiraRpcResults = {
  'jira.addIssueComment': JiraCommentResult
  'jira.cancelGenerateIssueSummary': { ok: true }
  'jira.connect': JiraConnectResult
  'jira.createIssue': JiraCreateIssueResult
  'jira.disconnect': { ok: true }
  'jira.generateIssueSummary': JiraIssueSummaryGenerationResult
  'jira.getIssue': JiraIssue | null
  'jira.getProjectStatusOrder': JiraProjectStatusOrder
  'jira.issueComments': JiraComment[]
  'jira.listAssignableUsers': JiraUser[]
  'jira.listCreateFields': JiraCreateField[]
  'jira.listFavouriteFilters': JiraFavouriteFilterList
  'jira.listIssueTypes': JiraIssueType[]
  'jira.listIssues': JiraIssue[] | JiraCollectionResult<JiraIssue>
  'jira.listPriorities': JiraPriority[]
  'jira.listProjects': JiraProject[]
  'jira.listTransitions': JiraTransition[]
  'jira.lookupIssueSummary': JiraIssue | null
  'jira.readStatus': JiraConnectionStatus
  'jira.searchIssues': JiraIssue[] | JiraCollectionResult<JiraIssue>
  'jira.searchUsers': JiraUser[]
  'jira.selectSite': JiraConnectionStatus
  'jira.status': JiraConnectionStatus
  'jira.testConnection': JiraConnectResult
  'jira.updateIssue': JiraMutationResult
}

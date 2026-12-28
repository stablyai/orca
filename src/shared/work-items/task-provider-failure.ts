import type { ClaudeLinearErrorCode } from '../linear/claude-linear-errors'

export type TaskProviderErrorCode =
  | ClaudeLinearErrorCode
  | 'linear.issuesLoadFailed'
  | 'linear.notConnected'
  | 'linear.otherConnectionPicked'
  | 'linear.createFailed'
  | 'linear.createdButUnavailable'
  | 'linear.updateFailed'
  | 'linear.commentFailed'
  | 'linear.projectCreateFailed'
  | 'linear.noApiKey'
  | 'linear.workspaceAuthExpired'
  | 'linear.projectNameRequired'
  | 'linear.projectIdRequired'
  | 'linear.projectNotFound'
  | 'linear.viewIdRequired'
  | 'linear.viewHasNoIssues'
  | 'linear.viewHasNoProjects'
  | 'jira.notConnected'
  | 'jira.titleRequired'
  | 'jira.labelsConflict'
  | 'jira.createFailed'
  | 'jira.updateFailed'
  | 'jira.commentFailed'
  | 'jira.credentialsRequired'
  | 'jira.projectRequired'
  | 'jira.issueTypeRequired'
  | 'jira.issueKeyRequired'
  | 'jira.updatesRequired'
  | 'jira.commentBodyRequired'
  | 'jira.invalidSiteUrl'
  | 'jira.passwordRequired'
  | 'jira.personalTokenRequired'
  | 'jira.apiTokenRequired'
  | 'jira.connectionFailed'
  | 'jira.invalidSiteIdentity'
  | 'jira.missingProjectIdentity'
  | 'jira.invalidIssuePage'
  | 'jira.incompleteIssuePage'
  | 'jira.repeatedIssueToken'
  | 'jira.issueSearchLimit'
  | 'jira.invalidProjectPage'
  | 'jira.incompleteProjectPage'
  | 'jira.projectListLimit'
  | 'jira.invalidCloudId'

export function taskProviderFailure(
  errorCode: TaskProviderErrorCode,
  error: string
): { ok: false; error: string; errorCode: TaskProviderErrorCode } {
  return { ok: false, error, errorCode }
}

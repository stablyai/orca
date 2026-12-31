import type { ClassifiedError } from '../../errors/classified-error'
import type {
  GetGitLabRateLimitResult,
  GitLabAssignableUser,
  GitLabAuthDiagnostic,
  GitLabCommentResult,
  GitLabDiscussionResolveResult,
  GitLabJobTraceResult,
  GitLabMergeMRResult,
  GitLabMRReviewersUpdateResult,
  GitLabMRUpdateResult,
  GitLabRetryJobResult,
  GitLabTodo,
  GitLabWorkItem,
  GitLabWorkItemDetails,
  ListMergeRequestsResult
} from '../../gitlab/gitlab-types'

type GitLabWriteResult = { ok: true } | { ok: false; error: string }

export type GitLabRpcResults = {
  'gitlab.addIssueComment': GitLabCommentResult
  'gitlab.addMRComment': GitLabCommentResult
  'gitlab.addMRInlineComment': GitLabCommentResult
  'gitlab.createIssue': { ok: true; number: number; url: string } | { ok: false; error: string }
  'gitlab.diagnoseAuth': GitLabAuthDiagnostic
  'gitlab.jobTrace': GitLabJobTraceResult
  'gitlab.listAssignableUsers': GitLabAssignableUser[]
  /** A host older than issue pagination sends no `totalPages`. */
  'gitlab.listIssues': { items: GitLabWorkItem[]; totalPages?: number; error?: ClassifiedError }
  'gitlab.listLabels': string[]
  'gitlab.listMRs': ListMergeRequestsResult
  'gitlab.listWorkItems': ListMergeRequestsResult
  'gitlab.mergeMR': GitLabMergeMRResult
  'gitlab.rateLimit': GetGitLabRateLimitResult
  'gitlab.resolveMRDiscussion': GitLabDiscussionResolveResult
  'gitlab.retryJob': GitLabRetryJobResult
  'gitlab.todos': GitLabTodo[]
  'gitlab.updateIssue': GitLabWriteResult
  'gitlab.updateMR': GitLabMRUpdateResult
  'gitlab.updateMRReviewers': GitLabMRReviewersUpdateResult
  'gitlab.updateMRState': GitLabWriteResult
  'gitlab.workItemByPath': GitLabWorkItem | null
  'gitlab.workItemDetails': GitLabWorkItemDetails | null
}

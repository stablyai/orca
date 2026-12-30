import type {
  GhAccountBindingInventory,
  GhAccountBindingValidationResult
} from '../../github/accounts/auth-types'
import type { GetRateLimitResult } from '../../github/api/rate-limit-types'
import type {
  GitHubRerunPRChecksResult,
  PRCheckDetail,
  PRCheckRunDetails
} from '../../github/checks/check-types'
import type { GitHubCommentResult, PRComment } from '../../github/comments/comment-types'
import type {
  GetProjectViewTableResult,
  GitHubProjectCommentMutationResult,
  GitHubProjectMutationResult,
  ListAccessibleProjectsResult,
  ListAssignableUsersBySlugResult,
  ListIssueTypesBySlugResult,
  ListLabelsBySlugResult,
  ListProjectViewsResult,
  ProjectWorkItemDetailsBySlugResult,
  ResolveProjectRefResult
} from '../../github/projects/project-result-types'
import type {
  GitHubAssignableUser,
  GitHubPRFileContents,
  IssueInfo
} from '../../github/pull-requests/pull-request-types'
import type { PRSnapshotReply } from '../../github/pull-requests/refresh/pull-request-refresh-types'
import type { GitHubRepositoryIdentity } from '../../github/repositories/repository-identity'
import type { GitHubLabelListItem } from '../../github/work-items/label-colors'
import type { GitHubPreviewRefused } from '../../github/work-items/work-item-preview-refusal'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails,
  ListWorkItemsResult
} from '../../github/work-items/work-item-types'
import type { ViewerPullRequestsResult } from '../../github/work-items/viewer-pull-requests'
import type { CodeHostFailure } from '../../source-control/code-host-failure-copy'
import type {
  GitHubCreateIssueResult,
  GitHubIssueUpdateResult
} from '../../work-items/issue-mutation-types'

type GitHubActionResult = { ok: true } | { ok: false; error: string }
type GitHubHostWorkItem = Omit<GitHubWorkItem, 'repoId'>

export type GitHubRpcResults = {
  'github.addIssueComment': GitHubCommentResult
  'github.addPRReviewComment': GitHubCommentResult
  'github.addPRReviewCommentReply': GitHubCommentResult
  'github.countWorkItems': number
  'github.createIssue': GitHubCreateIssueResult
  'github.issue': IssueInfo | null
  'github.listAssignableUsers': GitHubAssignableUser[]
  'github.listBindableAccounts': GhAccountBindingInventory
  'github.listIssues': IssueInfo[]
  'github.listLabels': GitHubLabelListItem[]
  'github.listViewerPullRequests': ViewerPullRequestsResult
  'github.listWorkItems': ListWorkItemsResult<GitHubHostWorkItem>
  'github.markPRReadyForReview': GitHubActionResult
  'github.mergePR': { ok: true; queued?: boolean } | { ok: false; error: string }
  'github.prCheckDetails': PRCheckRunDetails | null
  'github.prChecks': PRCheckDetail[]
  'github.prComments': PRComment[]
  'github.prFileContents': GitHubPRFileContents
  'github.prForBranch': PRSnapshotReply
  'github.project.addIssueCommentBySlug': GitHubProjectCommentMutationResult
  'github.project.clearItemField': GitHubProjectMutationResult
  'github.project.deleteIssueCommentBySlug': GitHubProjectMutationResult
  'github.project.listAccessible': ListAccessibleProjectsResult
  'github.project.listAssignableUsersBySlug': ListAssignableUsersBySlugResult
  'github.project.listIssueTypesBySlug': ListIssueTypesBySlugResult
  'github.project.listLabelsBySlug': ListLabelsBySlugResult
  'github.project.listViews': ListProjectViewsResult
  'github.project.resolveRef': ResolveProjectRefResult
  'github.project.updateIssueBySlug': GitHubProjectMutationResult
  'github.project.updateIssueCommentBySlug': GitHubProjectMutationResult
  'github.project.updateIssueTypeBySlug': GitHubProjectMutationResult
  'github.project.updateItemField': GitHubProjectMutationResult
  'github.project.updatePullRequestBySlug': GitHubProjectMutationResult
  'github.project.viewTable': GetProjectViewTableResult
  'github.project.workItemDetailsBySlug': ProjectWorkItemDetailsBySlugResult
  'github.rateLimit': GetRateLimitResult
  'github.removePRReviewers': GitHubActionResult
  'github.repoIssueSource': GitHubRepositoryIdentity | null
  'github.repoSlug': GitHubRepositoryIdentity | null
  'github.repoUpstream': GitHubRepositoryIdentity | null
  'github.requestPRReviewers': GitHubActionResult
  'github.rerunPRCheck': GitHubRerunPRChecksResult
  'github.rerunPRChecks': GitHubRerunPRChecksResult
  'github.resolveReviewThread': boolean
  'github.setPRAutoMerge': GitHubActionResult
  'github.setPRCommentReaction': boolean
  'github.setPRFileViewed': boolean
  'github.submitPRReview': { ok: true } | CodeHostFailure
  'github.updateIssue': GitHubIssueUpdateResult
  'github.updatePRState': GitHubActionResult
  'github.updatePRTitle': boolean
  'github.uploadAttachment': { url: string }
  'github.validateAccountBinding': GhAccountBindingValidationResult
  'github.workItem': GitHubHostWorkItem | null
  'github.workItemByOwnerRepo': GitHubHostWorkItem | GitHubPreviewRefused | null
  'github.workItemDetails': GitHubWorkItemDetails | null
}

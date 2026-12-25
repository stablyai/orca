/** GitHub invoke channels, one list per lazily loaded handler module. Imports nothing: main and the backend load it at startup. */
export const GITHUB_WORK_ITEM_CHANNELS = [
  'gh:issue',
  'gh:listIssues',
  'gh:createIssue',
  'gh:listWorkItems',
  'gh:countWorkItems',
  'gh:workItem',
  'gh:workItemByOwnerRepo',
  'gh:workItemDetails',
  'gh:notifyWorkItemMutated',
  'gh:prFileContents'
] as const
export type GitHubWorkItemChannel = (typeof GITHUB_WORK_ITEM_CHANNELS)[number]

export const GITHUB_PR_READ_CHANNELS = [
  'gh:repoSlug',
  'gh:repoUpstream',
  'gh:prChecks',
  'gh:prCheckDetails',
  'gh:prComments',
  'gh:setPRCommentReaction',
  'gh:resolveReviewThread'
] as const
export type GitHubPRReadChannel = (typeof GITHUB_PR_READ_CHANNELS)[number]

export const GITHUB_PROJECT_VIEW_CHANNELS = [
  'gh:listAccessibleProjects',
  'gh:resolveProjectRef',
  'gh:listProjectViews',
  'gh:getProjectViewTable',
  'gh:projectWorkItemDetailsBySlug',
  'gh:updateProjectItemField',
  'gh:clearProjectItemField',
  'gh:updateIssueBySlug',
  'gh:updatePullRequestBySlug',
  'gh:addIssueCommentBySlug',
  'gh:updateIssueCommentBySlug',
  'gh:deleteIssueCommentBySlug',
  'gh:listLabelsBySlug',
  'gh:listAssignableUsersBySlug',
  'gh:listIssueTypesBySlug',
  'gh:updateIssueTypeBySlug'
] as const
export type GitHubProjectViewChannel = (typeof GITHUB_PROJECT_VIEW_CHANNELS)[number]

export const GITHUB_PR_REVIEW_CHANNELS = [
  'gh:setPRFileViewed',
  'gh:addPRReviewCommentReply',
  'gh:addPRReviewComment'
] as const
export type GitHubPRReviewChannel = (typeof GITHUB_PR_REVIEW_CHANNELS)[number]

export const BACKEND_GITHUB_PR_MUTATION_CHANNELS = [
  'gh:updatePRTitle',
  'gh:mergePR',
  'gh:setPRAutoMerge',
  'gh:updatePRState',
  'gh:markPRReadyForReview',
  'gh:markPRDraft',
  'gh:rerunPRChecks',
  'gh:requestPRReviewers',
  'gh:removePRReviewers'
] as const

// The backend does not serve review submission yet, so its list leaves that channel out.
export const GITHUB_PR_MUTATION_CHANNELS = [
  ...BACKEND_GITHUB_PR_MUTATION_CHANNELS,
  'gh:submitPRReview'
] as const
export type GitHubPRMutationChannel = (typeof GITHUB_PR_MUTATION_CHANNELS)[number]

export const GITHUB_ISSUE_MUTATION_CHANNELS = [
  'gh:updateIssue',
  'gh:addIssueComment',
  'gh:listLabels',
  'gh:listAssignableUsers'
] as const
export type GitHubIssueMutationChannel = (typeof GITHUB_ISSUE_MUTATION_CHANNELS)[number]

export const GITHUB_ACCOUNT_CHANNELS = [
  'gh:viewer',
  'gh:checkOrcaStarred',
  'gh:starOrca',
  'gh:rateLimit',
  'gh:diagnoseAuth',
  'gh:listBindableAccounts',
  'gh:validateAccountBinding'
] as const
export type GitHubAccountChannel = (typeof GITHUB_ACCOUNT_CHANNELS)[number]

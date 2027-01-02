import {
  GIT_HISTORY_REFS_CAPABILITY,
  GIT_GRAPH_TAB_CAPABILITY,
  GIT_COMMIT_ACTIONS_CAPABILITY,
  GIT_BLAME_CAPABILITY,
  GIT_DIFF_SUBMODULE_HEAD_CAPABILITY
} from './git-graph-capabilities'
export const GITHUB_IDLE_PREVIEW_CAPABILITY = 'github.idle-preview.v2' as const
export const GITHUB_COMPLETE_PR_CHECK_OBSERVATION_CAPABILITY =
  'github.complete-pr-check-observation.v1' as const
export const GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY = 'github.markPRReadyForReview' as const
export const GITHUB_EXACT_WORK_ITEM_TARGET_RUNTIME_CAPABILITY =
  'github.exact-work-item-target.v1' as const
export const HOSTED_REVIEW_EXACT_BASE_RUNTIME_CAPABILITY = 'hostedReview.exact-base.v1' as const
export const HOSTED_REVIEW_EXACT_BASE_UPDATE_REQUIRED_MESSAGE =
  'This branch name requires a newer Orca server. Update the server and try again.'
// Hosts with this capability let mobile call github.markPRReadyForReview.
export const MOBILE_GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY =
  'mobile.github.markPRReadyForReview.v1' as const
// Hosts with this capability let mobile call github.markPRDraft; older hosts hide Mark as draft.
export const MOBILE_GITHUB_MARK_PR_DRAFT_RUNTIME_CAPABILITY =
  'mobile.github.markPRDraft.v1' as const
export const GITHUB_RERUN_PR_CHECK_RUNTIME_CAPABILITY = 'github.rerunPRCheck.v1' as const
export const GITHUB_RERUN_PR_CHECK_UPDATE_REQUIRED_MESSAGE =
  'Rerunning a single check requires a newer Orca server. Update the server and try again.'
export const GITHUB_SUBMIT_PR_REVIEW_RUNTIME_CAPABILITY = 'github.submitPRReview.v1' as const
export const GITHUB_SUBMIT_PR_REVIEW_UPDATE_REQUIRED_MESSAGE =
  'Submitting a review requires a newer Orca server. Update the server and try again.'
export const GITLAB_READY_FOR_REVIEW_RUNTIME_CAPABILITY =
  'gitlab.updateMR.readyForReview.v1' as const
export const HOSTED_REVIEW_PROPERTIES_RUNTIME_CAPABILITY = 'hostedReview.properties.v1' as const
export const HOSTED_REVIEW_LABEL_CANDIDATES_RUNTIME_CAPABILITY =
  'hostedReview.labelCandidates.v1' as const
export const HOSTED_REVIEW_REVIEWER_CANDIDATES_RUNTIME_CAPABILITY =
  'hostedReview.reviewerCandidates.v1' as const
export const GITLAB_MARK_MR_DRAFT_RUNTIME_CAPABILITY = 'gitlab.updateMR.draft.v1' as const
export const GITLAB_MARK_MR_DRAFT_UPDATE_REQUIRED_MESSAGE =
  'Marking a merge request as draft requires a newer Orca server. Update the server and try again.'
// Older servers drop `involvement` from gitlab.listMRs and would list everyone's MRs.
export const GITLAB_MR_INVOLVEMENT_RUNTIME_CAPABILITY = 'gitlab.listMRs.involvement.v1' as const
export const GITLAB_MR_INVOLVEMENT_UPDATE_REQUIRED_MESSAGE =
  'Filtering merge requests by you requires a newer Orca server. Update the server and try again.'
// Older servers drop `query` from gitlab.listIssues and would list issues the search does not match.
export const GITLAB_ISSUE_SEARCH_RUNTIME_CAPABILITY = 'gitlab.listIssues.query.v1' as const
export const GITLAB_ISSUE_SEARCH_UPDATE_REQUIRED_MESSAGE =
  'Searching issues requires a newer Orca server. Update the server and try again.'
// Hosts with this capability approve only the head the reviewer saw.
export const GITLAB_MR_APPROVAL_RUNTIME_CAPABILITY = 'gitlab.updateMR.approvalAtHead.v1' as const
export const GITLAB_MR_APPROVAL_UPDATE_REQUIRED_MESSAGE =
  'Approving a merge request requires a newer Orca server. Update the server and try again.'
// Commit-message generation: the host plans Antigravity with the model the user configured.
// Kept for pre-#50123 clients; v1.4.286 also advertised it while retiring agy -p, so do not gate on it.
export const ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY =
  'git.antigravity-configured-model.v1' as const
// Hosts with this capability execute Antigravity headless text generation rather than falling back.
export const ANTIGRAVITY_HEADLESS_GENERATION_RUNTIME_CAPABILITY =
  'git.antigravity-headless-generation.v1' as const
export const ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE =
  'This remote Orca server does not support Antigravity text generation. Update the remote server or choose another Source Control AI agent.'
// Older servers lack bitbucket.connect; clients refuse rather than save the credential on the wrong machine.
export const BITBUCKET_CREDENTIALS_RUNTIME_CAPABILITY = 'bitbucket.credentials.v1' as const

export const SOURCE_CONTROL_RUNTIME_CAPABILITIES = [
  GIT_HISTORY_REFS_CAPABILITY,
  GIT_GRAPH_TAB_CAPABILITY,
  GIT_COMMIT_ACTIONS_CAPABILITY,
  GIT_BLAME_CAPABILITY,
  GIT_DIFF_SUBMODULE_HEAD_CAPABILITY,
  GITHUB_IDLE_PREVIEW_CAPABILITY,
  GITHUB_COMPLETE_PR_CHECK_OBSERVATION_CAPABILITY,
  GITHUB_EXACT_WORK_ITEM_TARGET_RUNTIME_CAPABILITY,
  HOSTED_REVIEW_EXACT_BASE_RUNTIME_CAPABILITY,
  HOSTED_REVIEW_PROPERTIES_RUNTIME_CAPABILITY,
  HOSTED_REVIEW_LABEL_CANDIDATES_RUNTIME_CAPABILITY,
  HOSTED_REVIEW_REVIEWER_CANDIDATES_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY,
  ANTIGRAVITY_HEADLESS_GENERATION_RUNTIME_CAPABILITY,
  GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY,
  MOBILE_GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY,
  MOBILE_GITHUB_MARK_PR_DRAFT_RUNTIME_CAPABILITY,
  GITHUB_RERUN_PR_CHECK_RUNTIME_CAPABILITY,
  GITHUB_SUBMIT_PR_REVIEW_RUNTIME_CAPABILITY,
  GITLAB_READY_FOR_REVIEW_RUNTIME_CAPABILITY,
  GITLAB_MARK_MR_DRAFT_RUNTIME_CAPABILITY,
  GITLAB_MR_INVOLVEMENT_RUNTIME_CAPABILITY,
  GITLAB_ISSUE_SEARCH_RUNTIME_CAPABILITY,
  BITBUCKET_CREDENTIALS_RUNTIME_CAPABILITY,
  GITLAB_MR_APPROVAL_RUNTIME_CAPABILITY
] as const

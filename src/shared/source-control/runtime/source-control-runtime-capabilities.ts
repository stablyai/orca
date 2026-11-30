import {
  GIT_HISTORY_REFS_CAPABILITY,
  GIT_GRAPH_TAB_CAPABILITY,
  GIT_COMMIT_ACTIONS_CAPABILITY,
  GIT_BLAME_CAPABILITY
} from './git-graph-capabilities'
export const GITHUB_COMPLETE_PR_CHECK_OBSERVATION_CAPABILITY =
  'github.complete-pr-check-observation.v1' as const
export const GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY = 'github.markPRReadyForReview' as const
export const GITHUB_EXACT_WORK_ITEM_TARGET_RUNTIME_CAPABILITY =
  'github.exact-work-item-target.v1' as const
// Hosts with this capability let mobile call github.markPRReadyForReview.
export const MOBILE_GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY =
  'mobile.github.markPRReadyForReview.v1' as const
// Hosts with this capability let mobile call github.markPRDraft; older hosts hide Mark as draft.
export const MOBILE_GITHUB_MARK_PR_DRAFT_RUNTIME_CAPABILITY =
  'mobile.github.markPRDraft.v1' as const
export const GITHUB_MARK_PR_READY_UPDATE_REQUIRED_MESSAGE =
  'Marking a pull request ready requires a newer Orca server. Update the server and try again.'
export const GITHUB_SUBMIT_PR_REVIEW_RUNTIME_CAPABILITY = 'github.submitPRReview.v1' as const
export const GITHUB_SUBMIT_PR_REVIEW_UPDATE_REQUIRED_MESSAGE =
  'Submitting a review requires a newer Orca server. Update the server and try again.'
export const GITLAB_READY_FOR_REVIEW_RUNTIME_CAPABILITY =
  'gitlab.updateMR.readyForReview.v1' as const
export const GITLAB_READY_FOR_REVIEW_UPDATE_REQUIRED_MESSAGE =
  'Marking a merge request ready requires a newer Orca server. Update the server and try again.'
// Older servers drop `involvement` from gitlab.listMRs and would list everyone's MRs.
export const GITLAB_MR_INVOLVEMENT_RUNTIME_CAPABILITY = 'gitlab.listMRs.involvement.v1' as const
export const GITLAB_MR_INVOLVEMENT_UPDATE_REQUIRED_MESSAGE =
  'Filtering merge requests by you requires a newer Orca server. Update the server and try again.'
// Still advertised so older clients send a saved Antigravity choice here, where it falls back.
export const ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY =
  'git.antigravity-configured-model.v1' as const
// Older servers lack bitbucket.connect; clients refuse rather than save the credential on the wrong machine.
export const BITBUCKET_CREDENTIALS_RUNTIME_CAPABILITY = 'bitbucket.credentials.v1' as const

export const SOURCE_CONTROL_RUNTIME_CAPABILITIES = [
  GIT_HISTORY_REFS_CAPABILITY,
  GIT_GRAPH_TAB_CAPABILITY,
  GIT_COMMIT_ACTIONS_CAPABILITY,
  GIT_BLAME_CAPABILITY,
  GITHUB_COMPLETE_PR_CHECK_OBSERVATION_CAPABILITY,
  GITHUB_EXACT_WORK_ITEM_TARGET_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY,
  GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY,
  MOBILE_GITHUB_MARK_PR_READY_RUNTIME_CAPABILITY,
  MOBILE_GITHUB_MARK_PR_DRAFT_RUNTIME_CAPABILITY,
  GITHUB_SUBMIT_PR_REVIEW_RUNTIME_CAPABILITY,
  GITLAB_READY_FOR_REVIEW_RUNTIME_CAPABILITY,
  GITLAB_MR_INVOLVEMENT_RUNTIME_CAPABILITY,
  BITBUCKET_CREDENTIALS_RUNTIME_CAPABILITY
] as const

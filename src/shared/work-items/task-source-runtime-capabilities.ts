import { GITHUB_IMAGE_ATTACHMENT_CAPABILITY } from '../github/attachments/image-attachment'
import { JIRA_AGENT_ACCESS_RUNTIME_CAPABILITY } from '../jira/jira-agent-capability'
import {
  JIRA_CURRENT_SPRINT_RUNTIME_CAPABILITY,
  JIRA_DETAIL_RUNTIME_CAPABILITIES,
  JIRA_TRANSITION_FIELDS_RUNTIME_CAPABILITY
} from '../jira/jira-detail-capabilities'
import { JIRA_STATUS_FILTER_RUNTIME_CAPABILITY } from '../jira/jira-quick-filters'
import { JIRA_SAVED_FILTER_RUNTIME_CAPABILITY } from '../jira/jira-saved-filter-capability'

export const TASK_SOURCE_CONTEXT_RUNTIME_CAPABILITY = 'task-source-context.v1' as const
export const GITHUB_CANONICAL_DETAILS_RUNTIME_CAPABILITY = 'github.canonical-details.v1' as const
export const GITHUB_EXACT_DETAILS_READ_INTENT_RUNTIME_CAPABILITY =
  'github.exact-details-read-intent.v1' as const
export const GITHUB_ACCOUNT_EXPECTATION_RUNTIME_CAPABILITY =
  'github.account-expectation.v1' as const
export const LINEAR_ISSUE_ATTRIBUTE_FILTER_RUNTIME_CAPABILITY =
  'linear.issue-attribute-filter.v1' as const
export const LINEAR_ISSUE_LIST_TEAM_FILTER_RUNTIME_CAPABILITY =
  'linear.issue-list-team-filter.v1' as const
/** Phones may call jira.connect; older hosts keep the "connect on your desktop" prompt. */
export const JIRA_MOBILE_CONNECT_RUNTIME_CAPABILITY = 'jira.mobile-connect.v1' as const
/** Phones may list Gitea work items (gitea.listWorkItems); older hosts keep Gitea off the phone. */
export const GITEA_MOBILE_TASKS_RUNTIME_CAPABILITY = 'gitea.mobile-tasks.v1' as const
/** Phones may read and comment on, close and reopen Gitea issues and PRs; older hosts open the workspace form. */
export const GITEA_MOBILE_ITEM_DETAIL_RUNTIME_CAPABILITY = 'gitea.mobile-item-detail.v1' as const

export const TASK_SOURCE_RUNTIME_CAPABILITIES = [
  TASK_SOURCE_CONTEXT_RUNTIME_CAPABILITY,
  GITHUB_CANONICAL_DETAILS_RUNTIME_CAPABILITY,
  GITHUB_EXACT_DETAILS_READ_INTENT_RUNTIME_CAPABILITY,
  GITHUB_ACCOUNT_EXPECTATION_RUNTIME_CAPABILITY,
  GITHUB_IMAGE_ATTACHMENT_CAPABILITY,
  LINEAR_ISSUE_ATTRIBUTE_FILTER_RUNTIME_CAPABILITY,
  LINEAR_ISSUE_LIST_TEAM_FILTER_RUNTIME_CAPABILITY,
  JIRA_TRANSITION_FIELDS_RUNTIME_CAPABILITY,
  JIRA_AGENT_ACCESS_RUNTIME_CAPABILITY,
  JIRA_CURRENT_SPRINT_RUNTIME_CAPABILITY,
  ...JIRA_DETAIL_RUNTIME_CAPABILITIES,
  JIRA_SAVED_FILTER_RUNTIME_CAPABILITY,
  JIRA_STATUS_FILTER_RUNTIME_CAPABILITY,
  JIRA_MOBILE_CONNECT_RUNTIME_CAPABILITY,
  GITEA_MOBILE_TASKS_RUNTIME_CAPABILITY,
  GITEA_MOBILE_ITEM_DETAIL_RUNTIME_CAPABILITY
] as const

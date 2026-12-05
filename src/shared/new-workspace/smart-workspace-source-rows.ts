import type { GitHubWorkItem } from '../github/work-items/work-item-types'
import type { GitLabWorkItem } from '../gitlab/gitlab-types'
import type { GiteaWorkItem } from '../gitea/gitea-types'
import type { JiraIssue } from '../jira/jira-types'
import type { LinearIssue } from '../linear/issue-types'
import type { TaskSourceContext } from '../work-items/task-source-context'

export type SmartNameMode =
  | 'smart'
  | 'github'
  | 'gitlab'
  | 'gitea'
  | 'branches'
  | 'linear'
  | 'jira'
  | 'text'

/** A Gitea issue or PR stamped with the repo that answered and the task source that reads it. */
export type SmartWorkspaceGiteaItem = GiteaWorkItem & {
  repoId: string
  sourceContext: TaskSourceContext | null
}

export type SmartWorkspaceSourceRow =
  | { kind: 'use-name'; value: string; name: string }
  | { kind: 'create-branch'; value: string; name: string }
  | { kind: 'github'; value: string; item: GitHubWorkItem }
  | { kind: 'gitlab'; value: string; item: GitLabWorkItem }
  | { kind: 'gitea'; value: string; item: SmartWorkspaceGiteaItem }
  | { kind: 'branch'; value: string; refName: string; localBranchName: string; label?: string }
  | { kind: 'linear'; value: string; issue: LinearIssue }
  | { kind: 'jira'; value: string; issue: JiraIssue }

const EMPTY_HINT_BY_MODE: Record<SmartNameMode, string> = {
  smart: 'Start typing to create a name or find a source.',
  github: 'Start typing to search GitHub PRs and issues.',
  gitlab: 'Start typing to search GitLab MRs and issues.',
  gitea: 'Start typing to search Gitea pull requests and issues.',
  branches: 'No matching branches.',
  linear: 'Start typing to search Linear issues.',
  jira: 'Start typing to search Jira issues, or paste an issue URL.',
  text: ''
}

export function getSmartWorkspaceEmptyHint(mode: SmartNameMode): string {
  return EMPTY_HINT_BY_MODE[mode]
}

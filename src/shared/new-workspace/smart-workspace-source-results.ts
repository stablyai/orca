import type { GitHubWorkItem } from '../github/work-items/work-item-types'
import type { GitLabWorkItem } from '../gitlab/gitlab-types'
import type { JiraIssue } from '../jira/jira-types'
import type { MatterIssue } from '../matter/matter-types'
import type { LinearIssue } from '../linear/issue-types'
import type { LinearCollectionResult } from '../linear/workspace-types'
import type { BaseRefSearchResult } from '../repository/repo-types'
import { branchRefLabel, branchRefLabels } from '../git/refs/branch-ref-label'
import { REPO_SEARCH_REFS_MAX_LIMIT } from '../git/refs/repo-search-limits'
import { parseJiraIssueUrl } from '../jira/jira-issue-url'
import { buildJiraTextMatchJql } from '../jira/jira-search-input-jql'
import type { GitHubIssueOrPRLink } from '../github/repositories/links'
import {
  buildSmartWorkspaceUrlSourceRows,
  type SmartWorkspaceGitLabUrlIntent
} from './smart-workspace-url-source-results'
import { isSmartWorkspaceSourceQueryWithinLimit } from './smart-workspace-source-query'

export { isSmartWorkspaceSourceQueryWithinLimit } from './smart-workspace-source-query'

export type SmartNameMode =
  | 'smart'
  | 'github'
  | 'gitlab'
  | 'branches'
  | 'linear'
  | 'jira'
  | 'matter'
  | 'text'

export type SmartWorkspaceSourceRow =
  | { kind: 'use-name'; value: string; name: string }
  | { kind: 'create-branch'; value: string; name: string }
  | { kind: 'github'; value: string; item: GitHubWorkItem }
  | { kind: 'gitlab'; value: string; item: GitLabWorkItem }
  | { kind: 'branch'; value: string; refName: string; localBranchName: string; label?: string }
  | { kind: 'linear'; value: string; issue: LinearIssue }
  | { kind: 'jira'; value: string; issue: JiraIssue }
  | { kind: 'matter'; value: string; issue: MatterIssue }

type LinearIssueSourceInput = LinearIssue[] | LinearCollectionResult<LinearIssue> | null | undefined

const EMPTY_HINT_BY_MODE: Record<SmartNameMode, string> = {
  smart: 'Start typing to create a name or find a source.',
  github: 'Start typing to search GitHub PRs and issues.',
  gitlab: 'Start typing to search GitLab MRs and issues.',
  branches: 'No matching branches.',
  linear: 'Start typing to search Linear issues.',
  jira: 'Start typing to search Jira issues, or paste an issue URL.',
  matter: 'Start typing to search Matter issues.',
  text: ''
}

export function getSmartWorkspaceEmptyHint(mode: SmartNameMode): string {
  return EMPTY_HINT_BY_MODE[mode]
}

/** The trimmed query when it is short enough and has words to search for; null otherwise. */
export function getJiraIssueSearchQuery(query: string): string | null {
  const trimmed = query.trim()
  return isSmartWorkspaceSourceQueryWithinLimit(trimmed) && buildJiraTextMatchJql(trimmed)
    ? trimmed
    : null
}

export function isBlockingJiraUrlIntent(mode: SmartNameMode, value: string): boolean {
  return (mode === 'smart' || mode === 'jira') && parseJiraIssueUrl(value) !== null
}

export function isBlockingTaskUrlResolution({
  sourceIntent,
  isQueryStale,
  githubLoading,
  gitlabLoading
}: {
  sourceIntent: 'github' | 'gitlab' | null
  isQueryStale: boolean
  githubLoading: boolean
  gitlabLoading: boolean
}): boolean {
  if (sourceIntent === null) {
    return false
  }
  return isQueryStale || (sourceIntent === 'github' ? githubLoading : gitlabLoading)
}

function toJiraSourceRow(issue: JiraIssue): SmartWorkspaceSourceRow {
  return { kind: 'jira', value: `jira-${issue.siteId ?? ''}-${issue.key}`, issue }
}

function toGitHubSourceRow(item: GitHubWorkItem): SmartWorkspaceSourceRow {
  return { kind: 'github', value: `github-${item.repoId}-${item.type}-${item.number}`, item }
}

export function getBranchSearchRequest({
  branchesEnabled,
  disabled,
  textOnly,
  mode,
  selectedRepoId,
  query,
  limit,
  excludedCount = 0,
  listsBranches = false
}: {
  branchesEnabled?: boolean
  disabled: boolean
  textOnly: boolean
  mode: SmartNameMode
  selectedRepoId: string | null
  query: string
  limit: number
  excludedCount?: number
  /** Smart mode lists branches before anything is typed. */
  listsBranches?: boolean
}): { repoId: string; query: string; limit: number } | null {
  if (
    branchesEnabled === false ||
    disabled ||
    textOnly ||
    !isSmartWorkspaceSourceQueryWithinLimit(query) ||
    !selectedRepoId
  ) {
    return null
  }
  const trimmedQuery = query.trim()
  if (mode !== 'branches' && (mode !== 'smart' || (!listsBranches && trimmedQuery === ''))) {
    return null
  }
  const fetchLimit = Math.min(limit + Math.max(0, excludedCount), REPO_SEARCH_REFS_MAX_LIMIT)
  return { repoId: selectedRepoId, query: trimmedQuery, limit: fetchLimit }
}

/** Hold provider results during 200ms debounce, but clear immediately on empty input so stale rows cannot remain selectable. */
export function getVisibleHeldProviderResults<T>({
  items,
  value,
  debouncedQuery
}: {
  items: readonly T[]
  value: string
  debouncedQuery: string
}): T[] {
  if (!isSmartWorkspaceSourceQueryWithinLimit(value)) {
    return []
  }
  if (value.trim() === '' && debouncedQuery.trim() !== '') {
    return []
  }
  return items.slice()
}

export function getVisibleBranchResults({
  branches,
  mode,
  resultRepoId,
  resultQuery,
  selectedRepoId,
  value
}: {
  branches: BaseRefSearchResult[]
  mode: SmartNameMode
  resultRepoId: string | null
  resultQuery: string | null
  selectedRepoId: string | null
  value: string
}): BaseRefSearchResult[] {
  if (!isSmartWorkspaceSourceQueryWithinLimit(value)) {
    return []
  }
  if (mode !== 'branches' && mode !== 'smart') {
    return []
  }
  if (!selectedRepoId || resultRepoId !== selectedRepoId || resultQuery === null) {
    return []
  }
  const currentQuery = value.trim()
  // Retain settled rows for prefix edits during debounce; drop unrelated queries such as feat → bug.
  if (currentQuery === '') {
    return resultQuery === '' ? branches : []
  }
  if (!shouldHoldSourceResultsForQuery({ resultQuery, value: currentQuery })) {
    return []
  }
  return branches
}

/** Max |live − settled| length while still treating a prefix as "still typing". */
const SOURCE_RESULT_HOLD_MAX_DELTA = 4

/** Bound prefix-hold length delta: a settled f must not remain under a long unrelated continuation for the full debounce. */
function shouldHoldSourceResultsForQuery({
  resultQuery,
  value
}: {
  resultQuery: string
  value: string
}): boolean {
  const currentQueryKey = value.trim().toLowerCase()
  const resultQueryKey = resultQuery.trim().toLowerCase()
  if (resultQueryKey === currentQueryKey) {
    return true
  }
  if (!currentQueryKey.startsWith(resultQueryKey) && !resultQueryKey.startsWith(currentQueryKey)) {
    return false
  }
  return Math.abs(currentQueryKey.length - resultQueryKey.length) <= SOURCE_RESULT_HOLD_MAX_DELTA
}

export function buildSmartWorkspaceSourceRows({
  branches,
  excludedBranchNames,
  githubItems,
  githubUrlIntent,
  gitlabAvailable,
  gitlabItems,
  gitlabUrlIntent,
  jiraIntent = false,
  jiraIssue,
  jiraIssues = [],
  linearAvailable,
  linearIssues,
  linearUrlIntentOwnsResults = false,
  listsBranches = false,
  matterAvailable = false,
  matterIssues = [],
  mode,
  resultLimit,
  value
}: {
  branches: BaseRefSearchResult[]
  excludedBranchNames?: ReadonlySet<string>
  githubItems: GitHubWorkItem[]
  githubUrlIntent?: GitHubIssueOrPRLink | null
  gitlabAvailable: boolean
  gitlabItems: GitLabWorkItem[]
  gitlabUrlIntent?: SmartWorkspaceGitLabUrlIntent | null
  jiraIntent?: boolean
  jiraIssue?: JiraIssue | null
  jiraIssues?: JiraIssue[]
  linearAvailable: boolean
  linearIssues: LinearIssueSourceInput
  linearUrlIntentOwnsResults?: boolean
  /** Smart mode lists branches before anything is typed. */
  listsBranches?: boolean
  matterAvailable?: boolean
  matterIssues?: MatterIssue[]
  mode: SmartNameMode
  resultLimit: number
  value: string
}): SmartWorkspaceSourceRow[] {
  // Why: a pasted issue URL resolves to exactly one issue — every other source is noise.
  if (jiraIntent) {
    return jiraIssue ? [toJiraSourceRow(jiraIssue)] : []
  }
  if (!isSmartWorkspaceSourceQueryWithinLimit(value)) {
    return []
  }
  const resolvedLinearIssues = Array.isArray(linearIssues)
    ? linearIssues
    : Array.isArray(linearIssues?.items)
      ? linearIssues.items
      : []
  // Why: a full task URL is unambiguous, so unrelated held rows must never remain selectable.
  const urlSourceRows = buildSmartWorkspaceUrlSourceRows({
    githubItems,
    githubUrlIntent,
    gitlabAvailable,
    gitlabItems,
    gitlabUrlIntent,
    linearAvailable,
    linearIssues: resolvedLinearIssues,
    linearUrlIntentOwnsResults,
    mode,
    resultLimit,
    value
  })
  if (urlSourceRows !== null) {
    return urlSourceRows
  }
  const trimmed = value.trim()
  const nextRows: SmartWorkspaceSourceRow[] = []
  if (trimmed && mode === 'smart') {
    // Why: stable cmdk value — embedding the query remounted the row every keystroke.
    nextRows.push({ kind: 'use-name', value: 'use-name', name: trimmed })
  }
  if (mode === 'text') {
    return nextRows
  }
  if (mode === 'smart' || mode === 'github') {
    nextRows.push(...githubItems.map(toGitHubSourceRow))
  }
  if (gitlabAvailable && (mode === 'smart' || mode === 'gitlab')) {
    nextRows.push(
      ...gitlabItems.map((item) => ({
        kind: 'gitlab' as const,
        value: `gitlab-${item.repoId}-${item.type}-${item.number}`,
        item
      }))
    )
  }
  const shouldShowBranches =
    mode === 'branches' || (mode === 'smart' && (listsBranches || trimmed.length > 0))
  if (shouldShowBranches) {
    const branchExactMatch =
      Boolean(excludedBranchNames?.has(trimmed)) ||
      branches.some((b) => branchRefLabel(b.refName) === trimmed || b.localBranchName === trimmed)
    if (trimmed && mode === 'branches' && !branchExactMatch) {
      nextRows.push({ kind: 'create-branch', value: 'create-branch', name: trimmed })
    }
    const visibleBranches = branches
      .filter(
        (b) => !(b.refName.startsWith('refs/heads/') && excludedBranchNames?.has(b.localBranchName))
      )
      .slice(0, resultLimit)
    const labels = branchRefLabels(visibleBranches.map((b) => b.refName))
    for (const b of visibleBranches) {
      const label = labels.get(b.refName)
      nextRows.push({
        kind: 'branch',
        value: `branch-${b.refName}`,
        refName: b.refName,
        ...(label !== branchRefLabel(b.refName) ? { label } : {}),
        localBranchName: b.localBranchName
      })
    }
  }
  if (linearAvailable && (mode === 'smart' || mode === 'linear')) {
    // Recover from mixed-version responses briefly returning paginated collections in this array render path.
    nextRows.push(
      ...resolvedLinearIssues.map((issue) => ({
        kind: 'linear' as const,
        value: `linear-${issue.id}`,
        issue
      }))
    )
  }
  if (mode === 'jira') {
    nextRows.push(...jiraIssues.map(toJiraSourceRow))
  }
  if (matterAvailable && (mode === 'smart' || mode === 'matter')) {
    // Match branches: limit this source on its own, never the shared row list.
    nextRows.push(
      ...matterIssues.slice(0, resultLimit).map((issue) => ({
        kind: 'matter' as const,
        value: `matter-${issue.id}`,
        issue
      }))
    )
  }
  // Each source is limited on its own: one shared limit let a full GitHub page hide every branch.
  return nextRows
}

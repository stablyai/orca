import { getTaskPresetQuery, isTaskViewPresetId } from './task-preset-query'
import { parseGitHubIssueOrPRLink } from '../github/repositories/links'
import { hasExplicitTaskScope, parseTaskQuery, withTaskScope } from './task-query'
import type { TaskResumeState, TaskViewPresetId } from '../ui-chrome/ui-chrome-types'
export type GitHubTaskKind = 'issues' | 'prs'

export function isPRFocusedTaskView(preset: TaskViewPresetId | null, query: string): boolean {
  const parsed = parseTaskQuery(query)
  if (parsed.scope === 'issue') {
    return false
  }
  if (preset === 'prs' || preset === 'my-prs' || preset === 'review') {
    return true
  }
  return (
    parsed.scope === 'pr' ||
    parsed.state === 'merged' ||
    parsed.draft ||
    parsed.reviewRequested !== null ||
    parsed.reviewedBy !== null
  )
}

export function normalizeGitHubTaskPreset(preset: unknown): TaskViewPresetId {
  // 'all' is the untouched settings default; with no chosen default the page lands on PRs.
  return isTaskViewPresetId(preset) && preset !== 'all' ? preset : 'prs'
}

/** The saved last tab wins over the default setting. */
export function resolveGitHubLandingPreset(
  savedPreset: unknown,
  defaultPreset: unknown
): TaskViewPresetId {
  if (isTaskViewPresetId(savedPreset)) {
    // A saved legacy mixed view kept opening Issues.
    return savedPreset === 'all' ? 'issues' : savedPreset
  }
  return normalizeGitHubTaskPreset(defaultPreset)
}

/** The query the GitHub Tasks list opens with; prefetchers must match it so the warm cache key hits. */
export function getGitHubLandingQuery(
  resume: Pick<TaskResumeState, 'githubItemsPreset' | 'githubItemsQuery'> | undefined,
  defaultPreset: unknown
): string {
  if (resume?.githubItemsPreset === null) {
    return (resume.githubItemsQuery ?? '').trim()
  }
  return getTaskPresetQuery(resolveGitHubLandingPreset(resume?.githubItemsPreset, defaultPreset))
}

export function getGitHubTaskKind(preset: TaskViewPresetId | null, query: string): GitHubTaskKind {
  return isPRFocusedTaskView(preset, query) ? 'prs' : 'issues'
}

export function getDefaultPresetForGitHubTaskKind(kind: GitHubTaskKind): TaskViewPresetId {
  return kind === 'prs' ? 'prs' : 'issues'
}

export function scopeGitHubTaskSearch(query: string, kind: GitHubTaskKind): string {
  const trimmed = query.trim()
  if (!trimmed) {
    return getTaskPresetQuery(getDefaultPresetForGitHubTaskKind(kind))
  }
  const parsed = parseTaskQuery(trimmed)
  if (hasExplicitTaskScope(trimmed)) {
    // Naming both types reads both per repo, then truncates rows that never show; keep the selected type.
    return parsed.scope === 'all'
      ? withTaskScope(trimmed, kind === 'prs' ? 'pr' : 'issue')
      : trimmed
  }
  const scope =
    parsed.scope === 'all' ? parseGitHubIssueOrPRLink(parsed.freeText)?.type : parsed.scope
  const inferredKind = scope === 'pr' ? 'prs' : scope === 'issue' ? 'issues' : kind
  return `${inferredKind === 'prs' ? 'is:pr' : 'is:issue'} ${trimmed}`
}

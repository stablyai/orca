import type { GitHubWorkItem } from '../github/work-items/work-item-types'
import type { GitLabWorkItem } from '../gitlab/gitlab-types'
import type { JiraIssue } from '../jira/jira-types'
import type { LinearIssue } from '../linear/issue-types'
import { isPlainRecord } from '../validation/plain-record'
import type { TaskSourceId } from './task-providers'
import type { UnifiedTaskItem, UnifiedTaskKind } from './unified-task-types'

export * from './unified-task-types'

type RepoAttribution = {
  id: string
  displayName: string
}

const MAX_TITLE_CHARS = 500
const MAX_SUMMARY_CHARS = 2000
const MAX_STRING_FIELD_CHARS = 200
const MAX_ARRAY_ITEMS = 32

function readOpaqueIdentifier(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

export function isValidPluginTaskListPayload(rawResponse: unknown): boolean {
  return (
    Array.isArray(rawResponse) || (isPlainRecord(rawResponse) && Array.isArray(rawResponse.items))
  )
}

function readTrimmedString(value: unknown, maxChars = MAX_STRING_FIELD_CHARS): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }
  if (typeof value !== 'string') {
    return undefined
  }
  const trimmed = value.trim()
  if (!trimmed) {
    return undefined
  }
  return trimmed.length > maxChars ? trimmed.slice(0, maxChars) : trimmed
}

function sanitizeHttpUrl(value: unknown): string | undefined {
  const raw = readTrimmedString(value, 2048)
  if (!raw) {
    return undefined
  }
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString()
    }
    return undefined
  } catch {
    return undefined
  }
}

function readStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const result: string[] = []
  for (const entry of value) {
    if (result.length >= MAX_ARRAY_ITEMS) {
      break
    }
    const text =
      readTrimmedString(entry) ??
      (isPlainRecord(entry)
        ? (readTrimmedString(entry.name) ??
          readTrimmedString(entry.displayName) ??
          readTrimmedString(entry.login) ??
          readTrimmedString(entry.title))
        : undefined)
    if (text && !result.includes(text)) {
      result.push(text)
    }
  }
  return result.length > 0 ? result : undefined
}

function normalizeTaskKind(value: unknown): UnifiedTaskKind {
  const normalized = readTrimmedString(value)?.toLowerCase()
  if (normalized === 'pr' || normalized === 'pull_request' || normalized === 'pull-request') {
    return 'pr'
  }
  if (normalized === 'mr' || normalized === 'merge_request' || normalized === 'merge-request') {
    return 'mr'
  }
  if (normalized === 'issue' || normalized === 'bug' || normalized === 'story') {
    return 'issue'
  }
  return 'task'
}

export function normalizeGitHubWorkItemToUnifiedTask(
  item: Omit<GitHubWorkItem, 'repoId'> & { repoId?: string },
  repo?: RepoAttribution
): UnifiedTaskItem {
  const assignees = item.assignees
    ?.map((user) => user.login || user.name || '')
    .filter((entry) => entry.length > 0)
  return {
    id: item.id || `${item.type}:${item.number}`,
    key: `#${item.number}`,
    title: item.title,
    kind: item.type === 'pr' ? 'pr' : 'issue',
    state: item.state,
    url: sanitizeHttpUrl(item.url),
    sourceId: 'github',
    sourceLabel: 'GitHub',
    sourceKind: 'builtin',
    repoId: repo?.id ?? item.repoId,
    repoName: repo?.displayName,
    author: item.author ?? undefined,
    assignees: assignees && assignees.length > 0 ? assignees : undefined,
    labels: item.labels.length > 0 ? item.labels : undefined,
    branchName: item.branchName,
    updatedAt: item.updatedAt,
    createdAt: item.createdAt
  }
}

export function normalizeGitLabWorkItemToUnifiedTask(
  item: Omit<GitLabWorkItem, 'repoId'> & { repoId?: string },
  repo?: RepoAttribution
): UnifiedTaskItem {
  return {
    id: item.id || `${item.type}:${item.number}`,
    key: item.type === 'mr' ? `!${item.number}` : `#${item.number}`,
    title: item.title,
    kind: item.type === 'mr' ? 'mr' : 'issue',
    state: item.state,
    url: sanitizeHttpUrl(item.url),
    sourceId: 'gitlab',
    sourceLabel: 'GitLab',
    sourceKind: 'builtin',
    repoId: repo?.id ?? item.repoId,
    repoName: repo?.displayName,
    author: item.author ?? undefined,
    labels: item.labels.length > 0 ? item.labels : undefined,
    branchName: item.branchName,
    updatedAt: item.updatedAt
  }
}

export function normalizeLinearIssueToUnifiedTask(issue: LinearIssue): UnifiedTaskItem {
  return {
    id: issue.id,
    key: issue.identifier,
    title: issue.title,
    kind: 'issue',
    state: issue.state.name,
    url: sanitizeHttpUrl(issue.url),
    sourceId: 'linear',
    sourceLabel: 'Linear',
    sourceKind: 'builtin',
    assignees: issue.assignee?.displayName ? [issue.assignee.displayName] : undefined,
    labels: issue.labels.length > 0 ? issue.labels : undefined,
    branchName: issue.branchName,
    updatedAt: issue.updatedAt,
    summary: readTrimmedString(issue.description, MAX_SUMMARY_CHARS)
  }
}

export function normalizeJiraIssueToUnifiedTask(issue: JiraIssue): UnifiedTaskItem {
  return {
    id: issue.id || issue.key,
    key: issue.key,
    title: issue.title,
    kind: 'issue',
    state: issue.status.name,
    url: sanitizeHttpUrl(issue.url),
    sourceId: 'jira',
    sourceLabel: 'Jira',
    sourceKind: 'builtin',
    author: issue.reporter?.displayName,
    assignees: issue.assignee?.displayName ? [issue.assignee.displayName] : undefined,
    labels: issue.labels.length > 0 ? issue.labels : undefined,
    updatedAt: issue.updatedAt,
    createdAt: issue.createdAt,
    summary: readTrimmedString(issue.description, MAX_SUMMARY_CHARS)
  }
}

type PluginTaskSourceMeta = {
  sourceId: TaskSourceId
  sourceLabel: string
  pluginKey: string
  pluginSourceId: string
  reposById?: ReadonlyMap<string, RepoAttribution>
}

function readPluginTaskAuthor(rawAuthor: unknown): string | undefined {
  const direct = readTrimmedString(rawAuthor)
  if (direct) {
    return direct
  }
  if (!isPlainRecord(rawAuthor)) {
    return undefined
  }
  return (
    readTrimmedString(rawAuthor.displayName) ??
    readTrimmedString(rawAuthor.name) ??
    readTrimmedString(rawAuthor.login)
  )
}

function readPluginTaskIdentity(
  raw: Record<string, unknown>,
  index: number
): { id: string; key: string } {
  const id =
    readOpaqueIdentifier(raw.id) ??
    readOpaqueIdentifier(raw.key) ??
    readOpaqueIdentifier(raw.identifier) ??
    readOpaqueIdentifier(raw.number) ??
    `item-${index + 1}`
  const rawNumber = readTrimmedString(raw.number)
  const key =
    readTrimmedString(raw.key) ??
    readTrimmedString(raw.identifier) ??
    (rawNumber ? `#${rawNumber}` : undefined) ??
    readTrimmedString(id) ??
    id
  return { id, key }
}

function normalizePluginTaskItem(
  raw: unknown,
  index: number,
  meta: PluginTaskSourceMeta
): UnifiedTaskItem | null {
  if (!isPlainRecord(raw)) {
    return null
  }
  const title = readTrimmedString(raw.title ?? raw.name ?? raw.summary, MAX_TITLE_CHARS)
  if (!title) {
    return null
  }
  const { id, key } = readPluginTaskIdentity(raw, index)
  const repoId = readTrimmedString(raw.repoId ?? raw.projectId)
  const repoName =
    readTrimmedString(raw.repoName ?? raw.projectName) ??
    (repoId ? meta.reposById?.get(repoId)?.displayName : undefined)
  const singleAssignee = readTrimmedString(raw.assignee)
  const assignees =
    readStringArray(raw.assignees) ?? (singleAssignee ? [singleAssignee] : undefined)
  const metadata = isPlainRecord(raw.metadata) ? raw.metadata : undefined
  return {
    id,
    key,
    title,
    kind: normalizeTaskKind(raw.kind ?? raw.type),
    state: readTrimmedString(raw.state ?? raw.status) ?? 'open',
    url: sanitizeHttpUrl(raw.url ?? raw.webUrl ?? raw.htmlUrl),
    sourceId: meta.sourceId,
    sourceLabel: meta.sourceLabel,
    sourceKind: 'plugin',
    pluginKey: meta.pluginKey,
    pluginSourceId: meta.pluginSourceId,
    repoId,
    repoName,
    author: readPluginTaskAuthor(raw.author),
    assignees,
    labels: readStringArray(raw.labels),
    branchName: readTrimmedString(raw.branchName ?? raw.sourceBranch),
    updatedAt: readTrimmedString(raw.updatedAt ?? raw.updated_at),
    createdAt: readTrimmedString(raw.createdAt ?? raw.created_at),
    summary: readTrimmedString(raw.summary ?? raw.description ?? raw.body, MAX_SUMMARY_CHARS),
    ...(metadata ? { metadata } : {})
  }
}

export function normalizePluginTaskItems(
  rawResponse: unknown,
  meta: PluginTaskSourceMeta
): UnifiedTaskItem[] {
  const rawItems = Array.isArray(rawResponse)
    ? rawResponse
    : isPlainRecord(rawResponse) && Array.isArray(rawResponse.items)
      ? rawResponse.items
      : []

  const normalized: UnifiedTaskItem[] = []
  for (let index = 0; index < rawItems.length; index++) {
    const item = normalizePluginTaskItem(rawItems[index], index, meta)
    if (item) {
      normalized.push(item)
    }
  }
  return normalized
}

export function sortUnifiedTaskItems(items: readonly UnifiedTaskItem[]): UnifiedTaskItem[] {
  return [...items].sort((left, right) => {
    const leftTs = left.updatedAt ? Date.parse(left.updatedAt) : Number.NaN
    const rightTs = right.updatedAt ? Date.parse(right.updatedAt) : Number.NaN
    const leftValid = Number.isFinite(leftTs)
    const rightValid = Number.isFinite(rightTs)
    if (leftValid && rightValid && rightTs !== leftTs) {
      return rightTs - leftTs
    }
    if (leftValid !== rightValid) {
      return leftValid ? -1 : 1
    }
    const sourceCompare = left.sourceId.localeCompare(right.sourceId)
    if (sourceCompare !== 0) {
      return sourceCompare
    }
    return left.key.localeCompare(right.key)
  })
}

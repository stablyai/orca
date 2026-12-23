import type { TaskSourceId } from './task-providers'

/** Standard plugin worker request name for `orca tasks list` and programmatic task reads. */
export const PLUGIN_TASK_SOURCE_LIST_METHOD = 'tasks.list'

export type UnifiedTaskKind = 'issue' | 'pr' | 'mr' | 'task'

export type UnifiedTaskStateFilter = 'open' | 'closed' | 'all'

export type UnifiedTaskItem = {
  /** Stable identifier within the source (e.g. "123", "ENG-42", "tapd-9001"). */
  id: string
  /** Display key shown in lists (e.g. "#123", "ENG-42", "!18"). */
  key: string
  title: string
  kind: UnifiedTaskKind
  state: string
  url?: string
  sourceId: TaskSourceId
  sourceLabel: string
  sourceKind: 'builtin' | 'plugin'
  pluginKey?: string
  pluginSourceId?: string
  repoId?: string
  repoName?: string
  author?: string
  assignees?: string[]
  labels?: string[]
  branchName?: string
  updatedAt?: string
  createdAt?: string
  summary?: string
  metadata?: Record<string, unknown>
}

export type UnifiedTaskSourceStatus = 'ok' | 'unsupported' | 'skipped' | 'error'

export type UnifiedTaskSourceReport = {
  sourceId: TaskSourceId
  label: string
  kind: 'builtin' | 'plugin'
  scope: 'repo' | 'account'
  status: UnifiedTaskSourceStatus
  itemCount: number
  repoIds: string[]
  pluginKey?: string
  pluginSourceId?: string
  message?: string
}

export type UnifiedTaskSourceDescriptor = {
  sourceId: TaskSourceId
  label: string
  kind: 'builtin' | 'plugin'
  scope: 'repo' | 'account'
  visible: boolean
  supportsList: boolean
  repoHosts?: string[]
  fallback?: boolean
  matchedRepoIds: string[]
  pluginKey?: string
  pluginSourceId?: string
  note?: string
}

export type UnifiedTaskListResult = {
  items: UnifiedTaskItem[]
  sources: UnifiedTaskSourceReport[]
}

export type PluginTaskListProjectInput = {
  id: string
  name: string
  path: string
  kind: 'git' | 'folder'
  remoteUrl: string | null
  remoteCanonicalKey: string | null
  remoteHost: string | null
}

export type PluginTaskListRequest = {
  sourceId: string
  sourceKey: TaskSourceId
  query?: string
  state: UnifiedTaskStateFilter
  limit: number
  projects: PluginTaskListProjectInput[]
}

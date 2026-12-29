export const DEFAULT_THREAD_ROW_DISPLAY = {
  projectBadge: true,
  workspaceName: true,
  projectName: false,
  agentIcon: false,
  timestamp: true,
  status: true
}

export type ThreadRowDisplay = typeof DEFAULT_THREAD_ROW_DISPLAY

export type ThreadGroupBy = 'none' | 'project' | 'workspace'

export const DEFAULT_THREAD_GROUP_BY: ThreadGroupBy = 'none'

export function normalizeThreadGroupBy(value: unknown): ThreadGroupBy {
  return value === 'project' || value === 'workspace' ? value : DEFAULT_THREAD_GROUP_BY
}

/** What an assistant's worker rows show, in the Threads list's terms. */
export type WorkerRowDisplay = Pick<
  ThreadRowDisplay,
  'projectBadge' | 'projectName' | 'agentIcon' | 'timestamp' | 'status'
>

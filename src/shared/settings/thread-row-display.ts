export const DEFAULT_THREAD_ROW_DISPLAY = {
  showOnlyHomeThreads: false,
  projectBadge: true,
  workspaceName: true,
  projectName: false,
  agentIcon: false,
  timestamp: true,
  status: true
}

export type ThreadRowDisplay = typeof DEFAULT_THREAD_ROW_DISPLAY

/** What an assistant's worker rows show, in the Threads list's terms. */
export type WorkerRowDisplay = Pick<
  ThreadRowDisplay,
  'projectBadge' | 'projectName' | 'agentIcon' | 'timestamp' | 'status'
>

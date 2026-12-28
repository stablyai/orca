export const LOCAL_TASK_STATUSES = ['todo', 'in-progress', 'done'] as const

export type LocalTaskStatus = (typeof LOCAL_TASK_STATUSES)[number]

export type LocalTask = {
  id: number
  /** Derived from the project and id on every read, never saved. */
  url: string
  title: string
  description: string
  status: LocalTaskStatus
  createdAt: number
  updatedAt: number
}

export type LocalTaskCreateInput = {
  title: string
  description?: string
}

export type LocalTaskPatch = Partial<Pick<LocalTask, 'title' | 'description' | 'status'>>

const LOCAL_TASK_URL_PREFIX = 'orca://local-task/v1/'

export function isLocalTaskStatus(value: unknown): value is LocalTaskStatus {
  return LOCAL_TASK_STATUSES.some((status) => status === value)
}

export function buildLocalTaskUrl(projectId: string, taskId: number): string {
  return `${LOCAL_TASK_URL_PREFIX}${encodeURIComponent(projectId)}/${taskId}`
}

export function isLocalTaskUrl(url: string): boolean {
  return url.startsWith(LOCAL_TASK_URL_PREFIX)
}

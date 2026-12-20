import type { NotionStatusBucket } from './notion-task-source'

export type NotionTask = {
  id: string
  title: string
  url: string
  status: string | null
  bucket: NotionStatusBucket | null
  assignees: string[]
  priority: string | null
  lastEditedTime: string | null
}

export type NotionListTasksArgs = {
  /** Null reads the workspace default mapping. */
  repoId: string | null
  query?: string
  cursor?: string
}

export type NotionListTasksResult =
  | { ok: true; dataSourceName: string; tasks: NotionTask[]; nextCursor: string | null }
  | { ok: false; error: string; unmapped?: boolean }

export type NotionGetTaskArgs = { repoId: string | null; pageId: string }

export type NotionGetTaskResult =
  | { ok: true; task: NotionTask; markdown: string; truncated: boolean }
  | { ok: false; error: string }

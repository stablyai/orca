import type { NotionOrganisationArgs } from './notion-types'
import type { NotionStatusBucket } from './notion-task-source'
import type { NotionTaskStatusControl } from './notion-write-back'

export type NotionTask = {
  /** The organisation it was read for; write-back must use this one. */
  organisationId?: string
  id: string
  title: string
  url: string
  status: string | null
  bucket: NotionStatusBucket | null
  assignees: string[]
  /** The mapping lists only chosen assignees and this task is one of theirs. */
  mine?: boolean
  priority: string | null
  lastEditedTime: string | null
}

export type NotionListTasksArgs = NotionOrganisationArgs & {
  /** Null reads the workspace default mapping. */
  repoId: string | null
  query?: string
  cursor?: string
}

export type NotionListTasksResult =
  | {
      ok: true
      dataSourceName: string
      tasks: NotionTask[]
      nextCursor: string | null
      /** The organisation these tasks belong to, as asked for. */
      organisationId?: string
    }
  | { ok: false; error: string; unmapped?: boolean }

export type NotionGetTaskArgs = NotionOrganisationArgs & {
  repoId: string | null
  pageId: string
}

export type NotionGetTaskResult =
  | {
      ok: true
      task: NotionTask
      markdown: string
      truncated: boolean
      /** Absent from hosts that predate write-back. */
      statusControl?: NotionTaskStatusControl | null
      readOnly?: boolean
      organisationId?: string
    }
  | { ok: false; error: string }

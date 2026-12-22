import type { NotionStatusBucket } from './notion-task-source'
import type { NotionOrganisationArgs } from './notion-types'

/** Notion allows 100 rich text parts of 2000 characters in one comment. */
export const NOTION_COMMENT_PART_LENGTH = 2000
export const NOTION_COMMENT_MAX_LENGTH = 100 * NOTION_COMMENT_PART_LENGTH

export type NotionTaskStatusChoice = {
  id: string
  name: string
  /** From the repo's status mapping. */
  bucket: NotionStatusBucket | null
}

export type NotionTaskStatusControl = {
  currentOptionId: string | null
  options: NotionTaskStatusChoice[]
}

export type NotionUpdateTaskStatusArgs = NotionOrganisationArgs & {
  repoId: string | null
  pageId: string
  optionId: string
}

export type NotionUpdateTaskStatusResult =
  | { ok: true; status: NotionTaskStatusChoice }
  | { ok: false; error: string }

/** Clients that predate read-only mode omit repoId; the workspace default then applies. */
export type NotionAddTaskCommentArgs = NotionOrganisationArgs & {
  repoId?: string | null
  pageId: string
  body: string
}

export const NOTION_READ_ONLY_ERROR =
  'This Notion database is read-only in Quibo. Change it in Settings.'

export type NotionAddTaskCommentResult = { ok: true } | { ok: false; error: string }

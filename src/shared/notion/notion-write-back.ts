import type { NotionStatusBucket } from './notion-task-source'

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

export type NotionUpdateTaskStatusArgs = {
  repoId: string | null
  pageId: string
  optionId: string
}

export type NotionUpdateTaskStatusResult =
  | { ok: true; status: NotionTaskStatusChoice }
  | { ok: false; error: string }

export type NotionAddTaskCommentArgs = { pageId: string; body: string }

export type NotionAddTaskCommentResult = { ok: true } | { ok: false; error: string }

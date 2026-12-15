/** The saved reply in a Drive comment thread, including Google Docs comments. */
export type DriveCommentWriteView = {
  account: string
  fileId: string
  commentId: string
  replyId: string
  done: 'Replied' | 'Resolved'
}

export type DriveRevisionSummary = {
  id: string
  mimeType?: string
  modifiedAt?: number
  originalFilename?: string
  /** Drive encodes byte counts as int64 strings; retain their full precision. */
  size?: string
  modifiedBy?: string
  keepForever?: boolean
}

export type DriveRevisionsView = {
  account: string
  fileId: string
  /** A reference that keeps a link-shared file's resource key for the next page. */
  ref: string
  revisions: DriveRevisionSummary[]
  nextPageToken?: string
}

/** The saved reply in a Drive comment thread, including Google Docs comments. */
export type DriveCommentWriteView = {
  account: string
  fileId: string
  commentId: string
  replyId: string
  done: 'Replied' | 'Resolved'
}

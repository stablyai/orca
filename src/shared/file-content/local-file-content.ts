export type LocalFileContent = {
  mediaUrl?: string
  /** Bytes behind `mediaUrl`, for viewers that no longer see the content. */
  size?: number
  content: string
  isBinary: boolean
  isImage?: boolean
  mimeType?: string
  fileIdentity?: string
  /** Live logs only: the file bytes behind `content`; encoding the text again can give another count. */
  contentByteLength?: number
  /** Baseline of the full file, including any unfinished line omitted from a log snapshot. */
  diskSignature?: string
}

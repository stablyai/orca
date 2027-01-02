export type LocalFileContent = {
  mediaUrl?: string
  /** Bytes behind `mediaUrl`, for viewers that no longer see the content. */
  size?: number
  content: string
  isBinary: boolean
  isImage?: boolean
  mimeType?: string
  fileIdentity?: string
  /** Live logs only: the file's byte length up to its last newline, counted before decoding. */
  completeLinesBytes?: number
  /** Editor baseline of `content`, when the read already hashed it. */
  diskSignature?: string
}

import type { LocalFileAccess } from './local-file-access'

export type LocalPathStatRequest = {
  filePath: string
  connectionId?: string
  access?: LocalFileAccess
  wakeWslDistro?: boolean
  includeFileIdentity?: boolean
  checkLocalChatAttachment?: boolean
}

/** What `fs:stat` and `files.stat` report about a path. */
export type PathStat = {
  size: number
  isDirectory: boolean
  mtime: number
  ctime?: number
  /** Permission bits (`mode & 0o777`); hosts that predate it omit it. */
  mode?: number
  /** Available for regular files when requested from a macOS desktop. */
  fileIdentity?: string
  /** Provided only on request by the local desktop for files in its current chat attachment store. */
  isLocalChatAttachment?: true
}

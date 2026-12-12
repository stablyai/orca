import type { LocalFileAccess } from './local-file-access'

export type LocalPathStatRequest = {
  filePath: string
  connectionId?: string
  access?: LocalFileAccess
  wakeWslDistro?: boolean
  checkLocalChatAttachment?: boolean
}

/** What `fs:stat` and `files.stat` report about a path. */
export type PathStat = {
  size: number
  isDirectory: boolean
  mtime: number
  /** Permission bits (`mode & 0o777`); hosts that predate it omit it. */
  mode?: number
  /** Provided only on request by the local desktop for files in its current chat attachment store. */
  isLocalChatAttachment?: true
}

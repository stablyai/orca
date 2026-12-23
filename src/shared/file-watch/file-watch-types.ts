import type { LocalFileAccess } from '../file-access/local-file-access'

/** A file link outside the workspace needs its own watch. Keep the destination path in main. */
export type ExternalFileLink = { outsideRoot: true }
export type SymlinkedFileTarget = string | ExternalFileLink | { unresolved: true } | null

/** What a watched file looks like on disk; equal snapshots mean nothing to reload. */
export type FileWatchSnapshot =
  | { state: 'bound'; identity: string; stamp: string }
  | { state: 'missing' }

export type FileWatchArgs = {
  /** Issued by the renderer, unique per watch it holds. */
  id: string
  filePath: string
  /** The access the editor read the file with. */
  access?: LocalFileAccess
  connectionId?: string
}

/** `unsupported`: no live watch for this path (remote, share, device); `snapshot` is one look for a check on show. */
export type FileWatchResult = {
  status: 'watching' | 'unavailable' | 'unsupported'
  snapshot?: FileWatchSnapshot
}

/** Main -> renderer: a watched file changed, went missing, or can no longer be watched. */
export type FileChangedPayload = {
  /** The path as the renderer asked to watch it. */
  filePath: string
  kind: 'update' | 'delete' | 'unavailable'
  snapshot?: FileWatchSnapshot
}

/** One file, watched while shown; every caller of a path shares one OS watch. */
export type FileWatchApi = {
  watchFile: (args: FileWatchArgs) => Promise<FileWatchResult>
  unwatchFile: (id: string) => Promise<void>
  onFileChanged: (callback: (payload: FileChangedPayload) => void) => () => void
}

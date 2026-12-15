import type { LocalFileAccess } from '../file-access/local-file-access'

export type WatchWorktreeArgs = {
  worktreePath: string
  connectionId?: string
  documentPath?: string
  access?: LocalFileAccess
}
export type UnwatchWorktreeArgs = {
  worktreePath: string
  connectionId?: string
  documentPath?: string
  handOver?: boolean
}
export type OnFsChangedOptions = { includeDocumentWatches?: boolean }

export type FsChangeEvent = {
  kind: 'create' | 'update' | 'delete' | 'rename' | 'overflow'
  absolutePath: string
  oldAbsolutePath?: string
  isDirectory?: boolean
}

export type FsChangedPayload = {
  worktreePath: string
  events: FsChangeEvent[]
  /** Exact local document path when this event comes from a single-document shallow watch. */
  documentPath?: string
  /** SSH connection the root was watched on; absent for local roots. Lets the renderer tell a local and an SSH root at the same path apart. */
  connectionId?: string
  /** Set on an overflow sent because the watch was down (re-watch, late install, reconnect), not because events were too many. */
  resync?: true
  /** With `resync`, a catch-up poll while the watch is still down: reconcile, but don't ask to watch again. */
  watchStillDown?: true
}

/** Main -> renderer: auto-reload for a local watch root stopped (crash-fuse cooldown, capacity or distro wait, unwatchable root, stalled OS events) or resumed. */
export type FsWatchPausedPayload = {
  /** The watch root path, spelled as in FsChangedPayload.worktreePath. */
  worktreePath: string
  paused: boolean
}

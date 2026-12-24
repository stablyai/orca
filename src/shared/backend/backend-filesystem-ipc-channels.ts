/** Shared filesystem watcher IPC channel lists owned by the desktop backend. */

export const FILESYSTEM_WATCHER_CHANNELS = ['fs:watchWorktree', 'fs:unwatchWorktree'] as const

export const FILE_WATCH_CHANNELS = ['fs:watchFile', 'fs:unwatchFile'] as const

/** Filesystem invoke channels currently owned by the desktop backend (root and file watches). */
export const BACKEND_FILESYSTEM_IPC_INVOKE_CHANNELS = [
  ...FILESYSTEM_WATCHER_CHANNELS,
  ...FILE_WATCH_CHANNELS
] as const

/** Sender-targeted filesystem push channels emitted by backend-owned watchers. */
export const BACKEND_FILESYSTEM_HOST_SEND_CHANNELS = [
  'fs:changed',
  'fs:watchPaused',
  'fs:fileChanged'
] as const

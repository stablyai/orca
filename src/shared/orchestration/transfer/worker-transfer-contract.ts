/**
 * Moving commits and files between workers on different hosts: the source host packs them, the
 * coordinator relays the pack in chunks over the connections it already has to both hosts, and the
 * target host checks and applies it. No shared remote and no git credentials are needed.
 */

/** Raw bytes per chunk: base64 of it plus the request fits a paired host's inbound frame. */
export const WORKER_TRANSFER_CHUNK_BYTES = 512 * 1024
export const DEFAULT_WORKER_TRANSFER_MAX_BYTES = 200 * 1024 * 1024
export const WORKER_TRANSFER_MAX_BYTES_LIMIT = 2 * 1024 * 1024 * 1024
export const MAX_SEND_FILES_PATHS = 256

/** Where shared commits land in the target repository: `<prefix>/<from dispatch>/<n>`. */
export const SHARED_REF_PREFIX = 'refs/orca/shared'
/** Where sent files land in the target worktree: `<dir>/<from dispatch>/<n>/`. */
export const INBOX_DIR = '.orca/inbox'

export const WORKER_TRANSFER_KINDS = ['commits', 'files'] as const
export type WorkerTransferKind = (typeof WORKER_TRANSFER_KINDS)[number]

/** One finished transfer as the coordinator records it and the worker page lists it. */
export type WorkerTransfer = {
  id: string
  kind: WorkerTransferKind
  fromDispatchId: string
  /** The worker it went to; null when it went to a host only. */
  toDispatchId: string | null
  fromHost: string
  toHost: string
  /** The n-th transfer from this worker to this target. */
  seq: number
  /** commits: the ref it landed on; files: null. */
  ref: string | null
  /** commits: the tip shared (a snapshot commit with --include-uncommitted). */
  tip: string | null
  commitCount: number
  /** files: the files sent; where they landed on the target. */
  files: string[]
  inbox: string | null
  /** A reviewer's worktree made from it on the target (folder workspace id). */
  reviewWorkspaceId: string | null
  bytes: number
  createdAt: string
}

/** A host as the target of a share: `dispatch:<id>` or `host:<name>`. */
export type WorkerTransferTarget =
  | { kind: 'dispatch'; dispatchId: string }
  | { kind: 'host'; host: string }

export function parseWorkerTransferTarget(value: string): WorkerTransferTarget | null {
  if (value.startsWith('dispatch:') && value.length > 'dispatch:'.length) {
    return { kind: 'dispatch', dispatchId: value.slice('dispatch:'.length) }
  }
  if (value.startsWith('host:') && value.length > 'host:'.length) {
    return { kind: 'host', host: value.slice('host:'.length) }
  }
  return null
}

/** A label safe as one ref component and one directory name. */
export function transferLabel(value: string): string {
  const safe = value.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[.-]+/, '')
  return safe.slice(0, 80) || 'unknown'
}

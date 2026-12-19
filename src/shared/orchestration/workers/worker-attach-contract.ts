/**
 * An agent started on an existing worker's worktree (arch §10): on the host that owns it, with a
 * role that says what it may change there.
 * - reviewer: works on its own detached snapshot of the parent's tree; no git writes.
 * - tester: works on the parent's live tree; no git writes (commits, pushes, ref or index changes).
 * - peer: the live tree with full access; two writers on one tree are the owner's choice.
 */
export const WORKER_ATTACH_ROLES = ['peer', 'tester', 'reviewer'] as const
export type WorkerAttachRole = (typeof WORKER_ATTACH_ROLES)[number]

/** The default when --role is not given: full access, as the owner chose for attached agents. */
export const DEFAULT_WORKER_ATTACH_ROLE: WorkerAttachRole = 'peer'

/** One attached agent as a parent's attachments list shows it. */
export type WorkerAttachment = {
  dispatchId: string
  parentDispatchId: string
  role: WorkerAttachRole
  /** Kept running when the parent ends. */
  keep: boolean
  /** Where it runs (this coordinator's environment ID for it; `local` here). */
  environmentId: string
  /** A reviewer's snapshot: the commit it reviews, its own clone, the folder workspace it runs in,
   *  and the worker's worktree with the ref there that pins the snapshot until the reviewer ends. */
  snapshotCommit: string | null
  snapshotPath: string | null
  snapshotWorkspaceId: string | null
  snapshotSourcePath: string | null
  snapshotRef: string | null
  createdAt: string
}

/** Whether the role may not write to git (refs, index, pushes). */
export function attachRoleIsReadOnlyGit(role: WorkerAttachRole): boolean {
  return role !== 'peer'
}

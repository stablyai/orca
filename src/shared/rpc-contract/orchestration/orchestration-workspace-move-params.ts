import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const archiveId = () => z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
const workspaceId = () => z.string().min(1).max(4096)
/** One folder name: never a path, so a target lays files only inside its own project group. */
export const folderNameSegment = () =>
  z
    .string()
    .regex(/^[^/\\\0]{1,255}$/)
    .refine((name) => name !== '.' && name !== '..')

/** `worktree move`: on this Orca, move a workspace (worktree or folder) with its chats and terminals. */
export const WorkspaceMoveParams = lazyZodSchema(() =>
  z.object({
    /** The workspace's id on the host it is on. */
    worktree: workspaceId(),
    /** The paired server the workspace is on (its environment id or name); absent: this computer. */
    from: z.string().min(1).optional(),
    /** A paired server's name or id, or `here`. */
    to: z.string().min(1),
    /** The project on the target; defaults to the workspace's own project, by name. */
    repo: z.string().min(1).optional(),
    /** Move chats that are in a turn: the turn is cut, and each agent resumes from where it stopped. */
    force: z.boolean().optional(),
    /** Only check the target; nothing moves. */
    dryRun: z.boolean().optional()
  })
)

/** The source reads what a move of the workspace would carry; nothing changes. */
export const WorkspaceMoveDescribeParams = lazyZodSchema(() =>
  z.object({ worktree: workspaceId() })
)

/** The target checks it can take the workspace; nothing changes. */
export const WorkspaceMovePrecheckParams = lazyZodSchema(() =>
  z.object({
    kind: z.enum(['worktree', 'folder']),
    repo: z.string().min(1).optional(),
    cloneUrl: z.string().min(1).max(4096).optional(),
    group: z.string().min(1).max(512).optional(),
    folderName: folderNameSegment().optional()
  })
)

/** The source half: close the workspace's terminals and archive its files under the move's ids. */
export const WorkspaceArchiveSealParams = lazyZodSchema(() =>
  z.object({
    worktree: workspaceId(),
    taskId: archiveId(),
    dispatchId: archiveId(),
    generation: z.number().int().nonnegative()
  })
)

/** The target half: rebuild the worktree, or lay the folder's files, and open terminals there. */
export const WorkspaceArchiveRestoreParams = lazyZodSchema(() =>
  z.object({
    taskId: archiveId(),
    dispatchId: archiveId(),
    generation: z.number().int().nonnegative(),
    kind: z.enum(['worktree', 'folder']),
    repo: z.string().min(1).optional(),
    cloneUrl: z.string().min(1).max(4096).optional(),
    group: z.string().min(1).max(512).optional(),
    name: folderNameSegment(),
    terminals: z.number().int().nonnegative().max(32)
  })
)

/** After a move: the source removes the workspace the target opened, or keeps it on failure. */
export const WorkspaceArchiveSettleParams = lazyZodSchema(() =>
  z.object({
    worktree: workspaceId(),
    taskId: archiveId(),
    dispatchId: archiveId(),
    moved: z.boolean()
  })
)

import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { folderNameSegment } from './orchestration-workspace-move-params'

const archiveId = () => z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)

/** The chat being moved: a native chat by its Orca session id, or a terminal pane running Claude or Codex. */
export const ChatMoveSource = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('chat'), sessionId: z.string().min(1).max(128) }),
    z.object({
      kind: z.literal('terminal'),
      paneKey: z.string().min(1).max(512),
      worktreeId: z.string().min(1).max(4096)
    })
  ])
)

/** `chat-move`: on this Orca, move a chat from where it runs to `to` (a paired server, or `here`). */
export const ChatMoveParams = lazyZodSchema(() =>
  z.object({
    source: ChatMoveSource,
    /** The paired server the chat runs on (its environment id or name); absent: this computer. */
    from: z.string().min(1).optional(),
    /** A paired server's name or id, or `here`. */
    to: z.string().min(1),
    /** The project on the target; defaults to the chat's own project, by name. */
    repo: z.string().min(1).optional(),
    /** Move a chat in a turn: the turn is cut, and the agent resumes from where it stopped. */
    force: z.boolean().optional(),
    /** A workspace move's rebuilt worktree on the target, which the chat opens in. */
    worktreeName: folderNameSegment().optional()
  })
)

/** The source half of a chat move, on the host that runs the chat. */
export const ChatArchiveSealParams = lazyZodSchema(() =>
  z.object({
    source: ChatMoveSource,
    taskId: archiveId(),
    dispatchId: archiveId(),
    generation: z.number().int().nonnegative(),
    force: z.boolean().optional()
  })
)

/** The target half of a chat move: rebuild the chat's worktree and open the chat there. */
export const ChatArchiveRestoreParams = lazyZodSchema(() =>
  z.object({
    taskId: archiveId(),
    dispatchId: archiveId(),
    generation: z.number().int().nonnegative(),
    repo: z.string().min(1).optional(),
    name: z.string().min(1).max(512).optional(),
    options: z.record(z.string(), z.string()).optional(),
    /** A workspace move's rebuilt worktree on the target, which the chat opens in. */
    worktreeName: folderNameSegment().optional()
  })
)

/** After a move: the chat's host learns whether the chat opened on its target. */
export const ChatArchiveSettleParams = lazyZodSchema(() =>
  z.object({
    taskId: archiveId(),
    dispatchId: archiveId(),
    moved: z.boolean()
  })
)

import { z } from 'zod'
import type { ThreadsSyncResult } from '../../threads/thread-sync-wire'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const ThreadsListParams = lazyZodSchema(() =>
  z.object({ revision: z.string().max(256).optional() })
)

// A thread's id names its workspace by path.
const ThreadId = lazyZodSchema(() => z.string().min(1).max(8192))

export const ThreadsChangeParams = lazyZodSchema(() =>
  z.discriminatedUnion('action', [
    z.object({ id: ThreadId, action: z.enum(['done', 'reopen', 'wake', 'delete']) }),
    z.object({
      id: ThreadId,
      action: z.literal('snooze'),
      forMs: z.number().int().positive().max(8_640_000_000_000)
    }),
    z.object({ id: ThreadId, action: z.literal('undo'), expect: z.string().min(1).max(256) })
  ])
)

const Clock = lazyZodSchema(() => z.number().finite().nonnegative())

const ReportedThread = lazyZodSchema(() =>
  z.object({
    workspace: z.string().min(1).max(8192),
    agent: z.string().min(1).max(256),
    pane: z.string().min(1).max(512),
    chat: z.string().min(1).max(512).optional(),
    provider: z.string().min(1).max(1024).optional(),
    choice: z
      .object({
        state: z.enum(['open', 'done', 'deleted']),
        at: Clock,
        turn: Clock.optional(),
        /** The person opened a deleted thread again. */
        reopened: z.literal(true).optional()
      })
      .optional(),
    last: z.object({ title: z.string().max(200), at: Clock, turn: Clock.optional() }).optional(),
    snooze: z
      .union([
        z.object({ until: Clock, setAt: Clock }),
        /** It came back by itself, or (`seen`) the person woke it. */
        z.object({ endedAt: Clock, seen: z.literal(true).optional() })
      ])
      .optional()
  })
)

/** `revision`: what the caller last read. `report`: its own threads that this host lacks or has older. */
export const ThreadsSyncParams = lazyZodSchema(() =>
  z.object({
    revision: z.string().max(256).optional(),
    /** On the host's clock. One thread that cannot be read must not keep the others out. */
    report: z.array(ReportedThread.nullable().catch(null)).max(300).optional()
  })
)

export type ThreadsSyncRequest = z.infer<typeof ThreadsSyncParams>
export type ThreadRpcResults = { 'threads.sync': ThreadsSyncResult }
export type ThreadsReport = NonNullable<ThreadsSyncRequest['report']>

export type ThreadsChangeRequest = z.infer<typeof ThreadsChangeParams>

import { z } from 'zod'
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

export type ThreadsChangeRequest = z.infer<typeof ThreadsChangeParams>

import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** A terminal (by handle) or a chat (by session id) into the folder named `group`; null takes it out. */
export const LayoutSetTabGroupParams = lazyZodSchema(() =>
  z
    .object({
      terminal: z.string().min(1).optional(),
      sessionId: z.string().min(1).optional(),
      group: z.string().min(1).nullable()
    })
    .refine((params) => (params.terminal === undefined) !== (params.sessionId === undefined), {
      message: 'Name exactly one tab: a terminal handle or a chat session id'
    })
)

export type RuntimeTabGroupSet = { worktreeId: string; tabId: string; group: string | null }

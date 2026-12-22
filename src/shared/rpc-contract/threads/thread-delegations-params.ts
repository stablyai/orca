import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const THREAD_DELEGATIONS_MAX_IDS = 5000

/** Orca session ids, or pane keys for terminal agents. */
export const ThreadDelegationsRead = lazyZodSchema(() =>
  z.object({ ids: z.array(z.string().min(1).max(512)).max(THREAD_DELEGATIONS_MAX_IDS) })
)

/** By requested id: the requested chat above it, and when it was last handed work. */
export type ThreadParents = Record<string, { id: string; at: number }>

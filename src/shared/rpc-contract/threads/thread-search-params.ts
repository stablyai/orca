import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const THREAD_SEARCH_MAX_CHATS = 2000

const id = lazyZodSchema(() => z.string().min(1).max(512))
const key = lazyZodSchema(() => z.string().min(1).max(2048))

export const ThreadSearch = lazyZodSchema(() =>
  z.object({
    query: z.string().min(1).max(500),
    chats: z
      .array(
        z.union([
          z.object({ key, sessionId: id }),
          z.object({
            key,
            agent: z.string().min(1).max(64),
            providerSessionId: id,
            cwd: z.string().max(4096).optional()
          })
        ])
      )
      .max(THREAD_SEARCH_MAX_CHATS)
  })
)

export type ThreadSearchChat = z.infer<typeof ThreadSearch>['chats'][number]

export type ThreadSearchResult = {
  /** Keys of the chats that hold the words. */
  matches: string[]
  /** How many chats could not be read. */
  unreadable: number
}

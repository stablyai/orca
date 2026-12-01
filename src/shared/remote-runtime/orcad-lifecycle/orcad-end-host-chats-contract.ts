import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Ends every chat the host runs, open or kept by its terminal daemon; Remove asks it. */
export const ORCAD_END_HOST_CHATS_METHOD = 'agentSession.endHostChats'

export const OrcadEndHostChatsResultSchema = lazyZodSchema(() =>
  z.object({ chats: z.number().int().nonnegative(), relays: z.number().int().nonnegative() })
)

export type OrcadEndHostChatsResult = z.infer<typeof OrcadEndHostChatsResultSchema>

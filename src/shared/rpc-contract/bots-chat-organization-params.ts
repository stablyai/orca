import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { requiredString } from './rpc-param-primitives'

/** `bots.chats.organize`: the owner's sidebar organization of one bot's chats. A chat is named by any
 *  session of its lineage; the host keeps it by the /clear root. */
export const BotChatsOrganize = lazyZodSchema(() =>
  z.discriminatedUnion('op', [
    z.object({
      op: z.literal('pin'),
      botId: requiredString('Missing bot id'),
      chatId: requiredString('Missing chat id'),
      pinned: z.boolean()
    })
  ])
)

export type BotChatsOrganizeResult = { chatId: string; pinned: boolean }

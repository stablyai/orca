import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { OptionalString, requiredString } from './rpc-param-primitives'

/** `orca bot work list`: the work a bot started; from its chat when no bot is named. */
export const BotWorkList = lazyZodSchema(() =>
  z.object({
    botId: OptionalString,
    callerSessionId: OptionalString
  })
)

export const BotWorkArchive = lazyZodSchema(() =>
  z
    .object({
      botId: OptionalString,
      callerSessionId: OptionalString,
      rowId: requiredString('A bot work row ID is required.'),
      expectedDispatchId: OptionalString
    })
    .strict()
)

/** `orca bot work forget`: the owner said to drop this conversation's work and start fresh. */
export const BotWorkForget = lazyZodSchema(() =>
  z.object({
    callerSessionId: requiredString('Run this from the conversation whose work to forget.')
  })
)

export type BotWorkListParams = z.infer<typeof BotWorkList>

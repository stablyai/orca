import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { OptionalBoolean, OptionalString } from './rpc-param-primitives'

/** `orca bot tree`: the calling chat's bot unless `botId` or `all` says otherwise. */
export const BotTreeRead = lazyZodSchema(() =>
  z.object({
    botId: OptionalString,
    all: OptionalBoolean,
    active: OptionalBoolean,
    orphans: OptionalBoolean,
    full: OptionalBoolean,
    callerSessionId: OptionalString
  })
)

export type BotTreeReadParams = z.infer<typeof BotTreeRead>

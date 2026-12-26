import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { BotModelRelaySchema, type BotModelRelay, type RelaySlot } from '../bots/bot-model-relay'
import type { BotModelRelayRuntimeState } from '../bots/bot-model-relay-state'
import { requiredString } from './rpc-param-primitives'

export const BotModelRelayRead = lazyZodSchema(() =>
  z.object({ botId: requiredString('Missing bot id') })
)
export type BotModelRelayReadParams = z.infer<typeof BotModelRelayRead>

export const BotModelRelaySet = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot id'),
    modelRelay: BotModelRelaySchema.nullable()
  })
)
export type BotModelRelaySetParams = z.infer<typeof BotModelRelaySet>

/** Manual "use this slot now" / "switch back to Model 1" / confirmed retry from halted. */
export const BotModelRelaySwitchSlot = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot id'),
    slot: z.union([z.literal(1), z.literal(2), z.literal(3)])
  })
)
export type BotModelRelaySwitchSlotParams = z.infer<typeof BotModelRelaySwitchSlot>

export type BotModelRelayReadResult = {
  botId: string
  config: BotModelRelay | null
  state: BotModelRelayRuntimeState
}

export type BotModelRelayMutationResult = BotModelRelayReadResult & {
  bot: unknown
  slot?: RelaySlot
}

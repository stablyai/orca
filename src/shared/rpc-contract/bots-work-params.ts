import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { ORCHESTRATION_WORKER_READ_SOURCES } from '../orchestration/workers/orchestration-worker-output'
import { OptionalFiniteNumber, OptionalString, requiredString } from './rpc-param-primitives'

/** `orca bot work list`: the work a bot started; from its chat when no bot is named. */
export const BotWorkList = lazyZodSchema(() =>
  z.object({
    botId: OptionalString,
    callerSessionId: OptionalString
  })
)

/** `orca bot work forget`: the owner said to drop this conversation's work and start fresh. */
export const BotWorkForget = lazyZodSchema(() =>
  z.object({
    callerSessionId: requiredString('Run this from the conversation whose work to forget.')
  })
)

/** Read-only preview of an archived worker conversation scoped to a single bot and dispatch. */
export const BotWorkerArchiveRead = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot id'),
    dispatchId: requiredString('Missing dispatch id'),
    expectedHostId: z.string().min(1).max(256).optional(),
    cursor: z.union([z.number().int().nonnegative(), z.string().min(1).max(2_048)]).optional(),
    limit: OptionalFiniteNumber,
    source: z.enum(ORCHESTRATION_WORKER_READ_SOURCES).optional()
  })
)
export type BotWorkerArchiveReadParams = z.infer<typeof BotWorkerArchiveRead>

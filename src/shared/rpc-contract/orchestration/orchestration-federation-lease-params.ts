import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalString, requiredString } from '../rpc-param-primitives'

export const ServerLeaseListParams = lazyZodSchema(() => z.object({}))

export const ServerLeaseConfirmLostParams = lazyZodSchema(() =>
  z.object({ server: requiredString('Missing --server') })
)

export const DispatchLeaseResolveParams = lazyZodSchema(() =>
  z.object({
    dispatch: requiredString('Missing --dispatch'),
    resolution: z.enum(['replaced', 'resumed', 'moving', 'abandoned']),
    replacement: OptionalString,
    /** The move that holds a 'moving' lease; required to settle it. */
    operation: OptionalString
  })
)

export const ServerLeaseSetAwayParams = lazyZodSchema(() =>
  z.object({ server: requiredString('Missing --server'), expected: z.boolean() })
)

export const WakeAnswerParams = lazyZodSchema(() =>
  z.object({
    dispatch: requiredString('Missing --dispatch'),
    generation: z.number().int().min(0),
    verdict: z.enum(['go', 'superseded']),
    /** The hold answered (its wokeAt from the lease's wakeHolds); an answer for an earlier hold is stale. */
    wokeAt: requiredString('Missing --woke-at')
  })
)

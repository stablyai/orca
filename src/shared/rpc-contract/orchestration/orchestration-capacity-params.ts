import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalString } from '../rpc-param-primitives'

/** `repo` adds that project's own limit and its live workers to the host's. */
export const CapacityShowParams = lazyZodSchema(() => z.object({ repo: OptionalString }))

/** `max` null removes the limit; with `repo`, the limit is that project's on this host. */
export const CapacitySetParams = lazyZodSchema(() =>
  z.object({
    max: z.number().int().min(0).max(10_000).nullable(),
    repo: OptionalString
  })
)

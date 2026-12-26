import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { normalizeExecutionHostId } from './execution-host'

// A host id the desktop spells; normalized, so a spelling this build cannot read drops.
export const normalizedExecutionHostIdSchema = lazyZodSchema(() =>
  z.string().transform((value, ctx) => {
    const hostId = normalizeExecutionHostId(value)
    if (!hostId) {
      ctx.addIssue({ code: 'custom', message: 'Invalid execution host id' })
      return z.NEVER
    }
    return hostId
  })
)

import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// Any params stay accepted, as when status.get declared none; `probe: true` asks for the liveness reply,
// `resources: true` for host capacity only (older hosts ignore it and send the full status).
export const StatusGetParams = lazyZodSchema(() =>
  z.preprocess(
    (params) =>
      typeof params === 'object' && params !== null && !Array.isArray(params) ? params : {},
    z.object({ probe: z.unknown().optional(), resources: z.unknown().optional() })
  )
)

/** A capacity-only read goes to the host itself, not through the client's cached status probe. */
export function isStatusResourcesRead(params: unknown): boolean {
  return (
    typeof params === 'object' &&
    params !== null &&
    'resources' in params &&
    params.resources === true
  )
}

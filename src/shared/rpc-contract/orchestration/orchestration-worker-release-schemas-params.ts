import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalString, requiredString } from '../rpc-param-primitives'
import { ORCHESTRATION_FLEET_PAGE_MAX } from '../../orchestration/fleet/orchestration-fleet-projection'

export const WorkerDispatchParams = lazyZodSchema(() =>
  z.object({
    dispatch: requiredString('Missing --dispatch'),
    /** From the paired Orca coordinating this Run only: its worker on another host making this call. */
    teammateFrom: OptionalString
  })
)

export const WorkerRetainParams = lazyZodSchema(() =>
  WorkerDispatchParams.omit({ teammateFrom: true }).strict()
)

export const WORKER_TERMINAL_LIST_STATES = [
  'active',
  'reclaimable',
  'retained',
  'release_pending',
  'release_unknown',
  'released'
] as const

const WORKER_LIST_LIMIT_ERROR = `Invalid --limit. Expected an integer between 1 and ${ORCHESTRATION_FLEET_PAGE_MAX}.`

export const WorkerListParams = lazyZodSchema(() =>
  z.object({
    run: z.string().min(1).optional(),
    terminalState: z.enum(WORKER_TERMINAL_LIST_STATES).optional(),
    cursor: z.string().min(1).max(2_048).optional(),
    limit: z
      .number({ error: WORKER_LIST_LIMIT_ERROR })
      .int(WORKER_LIST_LIMIT_ERROR)
      .min(1, WORKER_LIST_LIMIT_ERROR)
      .max(ORCHESTRATION_FLEET_PAGE_MAX, WORKER_LIST_LIMIT_ERROR)
      .optional(),
    includeRemote: z.boolean().optional(),
    paginate: z.boolean().optional(),
    // A paired server's own list, paged by its cursor.
    on: z.string().min(1).optional()
  })
)

/** A native chat's own Orca session id: the workers it started. */
export const SessionWorkersParams = lazyZodSchema(() =>
  z.object({ session: requiredString('Missing --session') })
)

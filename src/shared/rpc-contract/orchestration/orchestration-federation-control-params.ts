import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalFiniteNumber, requiredString } from '../rpc-param-primitives'
import { ORCHESTRATION_WORKER_READ_SOURCES } from '../../orchestration/workers/orchestration-worker-output'

export const FederationDispatchParams = lazyZodSchema(() =>
  z.object({
    dispatchId: requiredString('Missing Dispatch ID')
  })
)

export const FederationReleaseParams = lazyZodSchema(() =>
  FederationDispatchParams.extend({
    homeSettledState: z.enum(['abandoned', 'stopped']).optional()
  })
)

export const FederationReadParams = lazyZodSchema(() =>
  FederationDispatchParams.extend({
    cursor: OptionalFiniteNumber,
    limit: OptionalFiniteNumber
  })
)

export const FederationOutputReadParams = lazyZodSchema(() =>
  FederationDispatchParams.extend({
    cursor: z.union([z.number().int().nonnegative(), z.string().min(1).max(2_048)]).optional(),
    limit: OptionalFiniteNumber,
    source: z.enum(ORCHESTRATION_WORKER_READ_SOURCES).optional()
  })
)

export const FederationFleetSnapshotParams = lazyZodSchema(() =>
  z.object({
    dispatchIds: z.array(requiredString('Missing Dispatch ID')).min(1).max(100),
    includeModelWait: z.boolean().optional()
  })
)

/** The window of a settled Dispatch whose worker ran here, so this host reads its usage logs. */
export const FederationWorkerUsageParams = lazyZodSchema(() =>
  FederationDispatchParams.extend({
    agent: requiredString('Missing agent'),
    startedAt: z.number().finite().nullable(),
    completedAt: z.number().finite().nullable(),
    // Absent from an older home: its window then ends at the tail.
    nextStartedAt: z.number().finite().nullable().optional()
  })
)

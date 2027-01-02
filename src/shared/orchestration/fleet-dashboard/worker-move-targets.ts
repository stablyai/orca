import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { HOST_TRUST_TIERS, type HostTrustTier } from '../hosts/host-registry-contract'
import { formatMib } from '../hosts/host-resources-contract'
import type { FleetTranslate } from './fleet-dashboard-text'

/** Why a host takes no new worker now: its lease is not live, its agent limit or room is used
 *  up, or its owner is draining it. */
export const WORKER_TARGET_BLOCKS = ['away', 'full', 'draining'] as const
export type WorkerTargetBlock = (typeof WORKER_TARGET_BLOCKS)[number]

/** A computer a worker or chat can move to: this one (`here`, name null) or a paired server.
 *  worker false: a remote host only, which takes no workers; older coordinators omit the facts. */
export type WorkerMoveTarget = {
  id: string
  name: string | null
  worker?: boolean
  trust?: HostTrustTier
  ramLeftMib?: number | null
  /** Agent CLIs it has; null or absent when it could not say. */
  agents?: string[] | null
  /** Workers this coordinator runs there, and its limit (null: none). */
  load?: number
  cap?: number | null
  blocked?: WorkerTargetBlock | null
  /** The pool it is a pod of. */
  pool?: string | null
}

const WorkerMoveTargetsAnswer = lazyZodSchema(() =>
  z.object({
    targets: z.array(
      z.object({
        id: z.string(),
        name: z.string().nullable(),
        worker: z.boolean().optional(),
        trust: z.enum(HOST_TRUST_TIERS).optional(),
        ramLeftMib: z.number().nullable().optional(),
        agents: z.array(z.string()).nullable().optional().catch(undefined),
        load: z.number().optional().catch(undefined),
        cap: z.number().nullable().optional().catch(undefined),
        blocked: z.enum(WORKER_TARGET_BLOCKS).nullable().optional().catch(undefined),
        pool: z.string().nullable().optional().catch(undefined)
      })
    ),
    /** Pools a new worker can start in; older coordinators omit it. */
    pools: z.array(z.string()).optional().catch(undefined),
    /** Whether the worker fleet is on; off lists only this computer (for a start). An older
     *  coordinator omits it, and its chatWorkerStart knows only `pool`. */
    fleet: z.boolean().optional().catch(undefined)
  })
)

export function readWorkerMoveTargets(answer: unknown): WorkerMoveTarget[] {
  const parsed = WorkerMoveTargetsAnswer.safeParse(answer)
  return parsed.success ? parsed.data.targets : []
}

/** Where a new worker can start: the hosts, the pools, and the worker fleet's state; `legacy`
 *  is an older coordinator (its fleet on), which starts only here or in a pool. */
export type WorkerStartPlaces = {
  targets: WorkerMoveTarget[]
  pools: string[]
  fleet: 'on' | 'off' | 'legacy'
}

export function readWorkerStartPlaces(answer: unknown): WorkerStartPlaces | null {
  const parsed = WorkerMoveTargetsAnswer.safeParse(answer)
  return parsed.success
    ? {
        targets: parsed.data.targets,
        pools: parsed.data.pools ?? [],
        fleet: parsed.data.fleet === undefined ? 'legacy' : parsed.data.fleet ? 'on' : 'off'
      }
    : null
}

/** "Worker system login · 3.2 GiB free"; null when the coordinator said neither. */
export function workerMoveTargetDetail(
  t: FleetTranslate,
  target: Pick<WorkerMoveTarget, 'trust' | 'ramLeftMib'>,
  trustLabel: (tier: HostTrustTier) => string
): string | null {
  const parts = [
    target.trust ? trustLabel(target.trust) : null,
    typeof target.ramLeftMib === 'number'
      ? t('fleet.move.ramFree', '{{ram}} free', { ram: formatMib(target.ramLeftMib) })
      : null
  ].filter((part): part is string => part !== null)
  return parts.length > 0 ? parts.join(' · ') : null
}

import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { HOST_TRUST_TIERS, type HostTrustTier } from '../hosts/host-registry-contract'
import { formatMib } from '../hosts/host-resources-contract'
import type { FleetTranslate } from './fleet-dashboard-text'

/** A computer a worker or chat can move to: this one (`here`, name null) or a paired server.
 *  worker false: a remote host only, which takes no workers; older coordinators omit the facts. */
export type WorkerMoveTarget = {
  id: string
  name: string | null
  worker?: boolean
  trust?: HostTrustTier
  ramLeftMib?: number | null
}

const WorkerMoveTargetsAnswer = lazyZodSchema(() =>
  z.object({
    targets: z.array(
      z.object({
        id: z.string(),
        name: z.string().nullable(),
        worker: z.boolean().optional(),
        trust: z.enum(HOST_TRUST_TIERS).optional(),
        ramLeftMib: z.number().nullable().optional()
      })
    )
  })
)

export function readWorkerMoveTargets(answer: unknown): WorkerMoveTarget[] {
  const parsed = WorkerMoveTargetsAnswer.safeParse(answer)
  return parsed.success ? parsed.data.targets : []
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

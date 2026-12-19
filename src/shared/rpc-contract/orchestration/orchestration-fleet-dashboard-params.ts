import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { FLEET_EVENTS_PAGE_MAX } from '../../orchestration/fleet-dashboard/fleet-dashboard-contract'
import {
  FLEET_HISTORY_MAX_HOURS,
  FLEET_HISTORY_MAX_LIMIT
} from '../../orchestration/fleet-dashboard/fleet-history-contract'

const host = () => z.string().min(1).max(256)

export const FleetSnapshotParams = lazyZodSchema(() => z.object({}).strict())

/** Finished work and pod changes of the last `hours` (24 by default, 7 days at most). */
export const FleetHistoryParams = lazyZodSchema(() =>
  z
    .object({
      hours: z.number().int().min(1).max(FLEET_HISTORY_MAX_HOURS).optional(),
      limit: z.number().int().min(1).max(FLEET_HISTORY_MAX_LIMIT).optional()
    })
    .strict()
)

/** Newest first; `before` pages back by event id, `environmentId` narrows to one host. */
export const FleetEventsParams = lazyZodSchema(() =>
  z.object({
    limit: z.number().int().min(1).max(FLEET_EVENTS_PAGE_MAX).optional(),
    before: z.number().int().positive().optional(),
    environmentId: z.string().min(1).max(256).optional()
  })
)

export const FleetSubscribeParams = lazyZodSchema(() =>
  z.object({ after: z.number().int().nonnegative().optional() })
)

/** host: a host name or id, or `local` for this coordinator. */
export const FleetHostMemoryParams = lazyZodSchema(() => z.object({ host: host() }).strict())

/** One host's last hour of CPU, memory, disk and worker slots, as the coordinator sampled it. */
export const FleetHostResourceHistoryParams = lazyZodSchema(() =>
  z.object({ host: host() }).strict()
)

/** Space's reclaim list on one fleet host; `local` is this coordinator. */
export const FleetHostReclaimScanParams = lazyZodSchema(() =>
  z.object({ host: host(), idleDays: z.number().int().min(1).max(365).optional() }).strict()
)

/** A candidate from the host's scan the person saw (scanId); worktreeId names an Orca worktree to remove there. */
export const FleetHostReclaimApplyParams = lazyZodSchema(() =>
  z
    .object({
      host: host(),
      scanId: z.string().min(1).max(128),
      candidateId: z.string().min(1).max(4096),
      worktreeId: z.string().min(1).max(4096).optional()
    })
    .strict()
)

export const FleetRefreshParams = lazyZodSchema(() => z.object({}).strict())

export const FleetHostDrainParams = lazyZodSchema(() =>
  z.object({ host: host(), dryRun: z.boolean().optional() })
)

export const FleetHostUndrainParams = lazyZodSchema(() => z.object({ host: host() }))

/** expected: the owner says the host may go away now (its silence means away); false: back. */
export const FleetHostAwayParams = lazyZodSchema(() =>
  z.object({ host: host(), expected: z.boolean() })
)

/** to: a host name or id, or `here` for this coordinator. */
export const FleetWorkerMoveParams = lazyZodSchema(() =>
  z.object({ dispatch: z.string().min(1).max(256), to: host() })
)

export const FleetWorkerMoveCancelParams = lazyZodSchema(() =>
  z.object({ dispatch: z.string().min(1).max(256) })
)

/** "Continue on <account>": a worker stopped at its usage limit resumes on another saved account. */
export const FleetWorkerContinueOnParams = lazyZodSchema(() =>
  z.object({ dispatch: z.string().min(1).max(256), account: z.string().min(1).max(256) })
)

export const FleetPoolSuspendIdleParams = lazyZodSchema(() =>
  z.object({ pool: z.string().min(1).max(64) })
)

/** Use a paired host as a fleet worker as well as a remote host, or stop (it drains first). */
export const FleetHostRoleParams = lazyZodSchema(() => z.object({ host: host() }).strict())

/** On a worker host: offer computer use to work its coordinator places here (a person only), or stop. */
export const FleetComputerUseOfferParams = lazyZodSchema(() =>
  z.object({ offer: z.boolean() }).strict()
)

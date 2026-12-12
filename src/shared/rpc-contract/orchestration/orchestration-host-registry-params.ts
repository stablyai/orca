import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  HOST_CLASSES,
  HOST_TRUST_TIERS,
  WORK_WEIGHTS
} from '../../orchestration/hosts/host-registry-contract'

export const HostListParams = lazyZodSchema(() =>
  z.object({ refresh: z.boolean().optional() }).strict()
)

/** The "Runs on" choices a bot or automation editor offers. */
export const RunsOnChoicesParams = lazyZodSchema(() => z.object({}).strict())

const LABEL_KEY = /^[a-z0-9][a-z0-9_.-]{0,62}$/
const labelKey = () => z.string().regex(LABEL_KEY, 'Label keys are lowercase words')

/** Only the fields given change; the rest keep their stored or default value. */
export const HostSetParams = lazyZodSchema(() =>
  z
    .object({
      host: z.string().min(1).max(256),
      hostClass: z.enum(HOST_CLASSES).optional(),
      accepts: z.array(z.enum(WORK_WEIGHTS)).optional(),
      trust: z.enum(HOST_TRUST_TIERS).optional(),
      labels: z.record(labelKey(), z.string().min(1).max(128)).optional(),
      unlabel: z.array(labelKey()).optional(),
      maxWorkers: z.number().int().min(0).max(1000).nullable().optional(),
      /** RAM kept free for the host itself, MiB; null restores max(1.5 GiB, 10% of its RAM). */
      ramReserveMib: z.number().int().min(0).max(1_048_576).nullable().optional(),
      /** Disk always left free on its worktree volume, MiB; null restores 4 GiB. */
      diskFloorMib: z.number().int().min(0).max(16_777_216).nullable().optional(),
      /** Cap on the sum of workers' declared RAM there, MiB; null: no budget. */
      workerRamMib: z.number().int().min(0).max(16_777_216).nullable().optional(),
      /** Cap on the sum of workers' declared CPUs there; null: no budget. */
      workerCpu: z.number().min(0).max(4096).nullable().optional()
    })
    .strict()
)

/** Retires a fleet host that is not live (name or environment id); force stops its workers first. */
export const HostRemoveParams = lazyZodSchema(() =>
  z
    .object({
      host: z.string().min(1).max(256),
      force: z.boolean().optional()
    })
    .strict()
)

/** Links a host's repository to one of this coordinator's checkouts (or removes the link). */
export const HostRepoLinkParams = lazyZodSchema(() =>
  z
    .object({
      host: z.string().min(1).max(256),
      hostRepo: z.string().min(1).max(4096),
      repo: z.string().min(1).max(4096).optional(),
      remove: z.boolean().optional()
    })
    .strict()
)

export const HostRepoLinkListParams = lazyZodSchema(() =>
  z.object({ host: z.string().min(1).max(256).optional() }).strict()
)

/** A project's cap on workers at once (on every host and pool); null removes it. */
export const ProjectLimitSetParams = lazyZodSchema(() =>
  z
    .object({
      repo: z.string().min(1).max(4096),
      maxWorkers: z.number().int().min(0).max(1000).nullable()
    })
    .strict()
)

export const ProjectLimitListParams = lazyZodSchema(() => z.object({}).strict())

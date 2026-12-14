import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  HOST_TRUST_TIERS,
  MAX_MEMBER_WORKERS,
  WORK_WEIGHTS
} from '../../orchestration/hosts/host-registry-contract'

const poolName = () => z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'Pool names are lowercase words')

/** Only the fields given change; a new pool needs its repo and recipe. */
export const PoolSetParams = lazyZodSchema(() =>
  z
    .object({
      pool: poolName(),
      repoPath: z.string().min(1).max(4096).optional(),
      recipeId: z.string().min(1).max(256).optional(),
      maxMembers: z.number().int().min(1).max(64).optional(),
      /** Workers one member takes at once; null removes the limit. */
      memberMaxWorkers: z.number().int().min(1).max(MAX_MEMBER_WORKERS).nullable().optional(),
      idleSuspendSeconds: z.number().int().min(0).max(86_400).optional(),
      accepts: z.array(z.enum(WORK_WEIGHTS)).min(1).optional(),
      trust: z.enum(HOST_TRUST_TIERS).optional(),
      labels: z
        .record(z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,62}$/), z.string().min(1).max(128))
        .optional(),
      /** Member sizes per weight, each with the recipe that makes it; null removes that size. */
      sizes: z
        .record(
          z.enum(WORK_WEIGHTS),
          z
            .object({
              recipeId: z.string().min(1).max(256),
              cpu: z.number().positive().max(1024),
              memoryMib: z.number().int().positive().max(16_777_216),
              ephemeralMib: z.number().int().nonnegative().max(16_777_216)
            })
            .strict()
            .nullable()
        )
        .optional(),
      /** The cap on all running members together; null removes the budget. */
      budget: z
        .object({
          cpu: z.number().positive().max(100_000).nullable(),
          memoryMib: z.number().int().positive().max(1_073_741_824).nullable(),
          ephemeralMib: z.number().int().positive().max(1_073_741_824).nullable(),
          maxPods: z.number().int().positive().max(10_000).nullable()
        })
        .strict()
        .refine(
          (b) => Object.values(b).some((v) => v !== null),
          'A budget needs at least one limit'
        )
        .nullable()
        .optional()
    })
    .strict()
)

export const PoolListParams = lazyZodSchema(() =>
  z.object({ pool: poolName().optional() }).strict()
)

export const PoolRemoveParams = lazyZodSchema(() =>
  z.object({ pool: poolName(), destroyMembers: z.boolean().optional() }).strict()
)

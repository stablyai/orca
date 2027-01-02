import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { HOST_CAPABILITIES } from '../../orchestration/hosts/host-fleet-role-contract'

/** What placement reads of one task; its spec and other start options stay with the caller. */
const SpreadTaskParams = () =>
  z
    .object({
      weight: z.enum(['light', 'heavy']).optional(),
      profile: z.enum(['light', 'agent', 'heavy', 'typecheck']).optional(),
      ramMib: z.number().int().min(64).max(1_048_576).optional(),
      diskMib: z.number().int().min(0).max(16_777_216).optional(),
      needs: z.array(z.enum(HOST_CAPABILITIES)).max(8).optional(),
      agent: z.string().min(1).max(64).optional(),
      repo: z.string().min(1).max(4096).optional(),
      account: z.string().min(1).max(256).optional()
    })
    .strict()

/** A spread plan: one fresh sweep and where each task would go, without starting anything. */
export const SpreadPlanParams = lazyZodSchema(() =>
  z
    .object({
      /** A preset (here, vms, k8s, all) or a selector. */
      spread: z.string().min(1).max(512),
      tasks: z.array(SpreadTaskParams()).min(1).max(64)
    })
    .strict()
)

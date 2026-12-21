import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Saves the caller's own Bots layout by machine. `baseUpdatedAt` is the copy the edit was made on:
 *  a host holding a different copy keeps it and answers with it. */
export const BotMachineGroupsSet = lazyZodSchema(() =>
  z.object({
    baseUpdatedAt: z.number().finite().nonnegative(),
    groups: z.unknown()
  })
)

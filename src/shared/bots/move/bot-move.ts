import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** One move of a bot between two computers. `moveId` is never used again. */
export const BotMoveIdentity = lazyZodSchema(() =>
  z
    .strictObject({
      moveId: z.uuid(),
      botId: z.uuid(),
      installationId: z.uuid(),
      targetInstallationId: z.uuid()
    })
    .refine((move) => move.installationId !== move.targetInstallationId)
)
export type BotMoveIdentity = z.infer<typeof BotMoveIdentity>

/** What the computer a bot moves to has saved about one move. Once decided it never changes. */
export type BotArrivalState = {
  move: BotMoveIdentity
  state: 'arriving' | 'arrived' | 'cancelled'
}

import { z } from 'zod'
import type { Bot } from '../../bot-types'
import type { ChatMoveCreateParams } from '../../rpc-contract/chat-move/chat-move-params'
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
  /** What is not finished yet: the bot, the folder it waits in, and that one's name among the bots. */
  home?: { path: string; bot: Omit<Bot, 'folder' | 'folderWorkspaceId'>; folder?: string }
  /** Its chats not installed yet; each one's file is kept here until it is. */
  chats?: ChatMoveCreateParams[]
}

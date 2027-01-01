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

/** What the cloud last called a bot that ever moved, for the account it was asked as. `deleted`: a person
 *  deleted the bot here. */
export type BotMark = { account: string; mark: string; deleted?: true }

/** What the computer a bot leaves has saved about it, by bot. `locked`: nothing starts in it by itself.
 *  `hidden`: it is out of the list, so nobody can change it, and `bot` is its record. `open`: the other
 *  computer may have it. `gone`: it has. */
export type BotDeparture = {
  move: BotMoveIdentity
  state: 'locked' | 'hidden' | 'open' | 'gone'
  /** Whose cloud was asked to open it: another account's knows nothing of it. */
  account?: string
  bot?: Bot
  /** The locks of its chats are over. */
  chatsEnded?: true
}

export function departureOf(state: object, botId: string): BotDeparture | undefined {
  return Reflect.get(state, `botDeparture:${botId}`)
}

/** Out of the list while its move is decided: it comes back, or it is the other computer's. */
export const isHiddenDeparture = (row: BotDeparture | undefined): boolean =>
  row?.state === 'hidden' || row?.state === 'open'

/** What the computer a bot moves to has saved about one move. Once decided it never changes. */
export type BotArrivalState = {
  move: BotMoveIdentity
  state: 'arriving' | 'arrived' | 'cancelled'
  /** The move's own folder, here as long as something is left to do: the bot's home and its chats. */
  path?: string
  /** The bot until it is saved as one, which copy of its files is here, and its folder's name among the
   *  bots once that is chosen. */
  home?: { bot: Omit<Bot, 'folder' | 'folderWorkspaceId'>; copy?: number; folder?: string }
  /** Its chats not installed yet, each with the file in the move's folder that holds it. */
  chats?: ChatMoveCreateParams[]
}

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
      targetInstallationId: z.uuid(),
      /** Whose Orca Cloud knows the bot. Neither computer does anything of the move for another account. */
      account: z.string().min(1),
      /** Who gets it on the new computer, as its owner offered: that computer does nothing of the move for
       *  anybody else. */
      taker: z
        .strictObject({
          account: z.string().min(1),
          offerId: z.uuid(),
          orgId: z.string().min(1),
          orgName: z.string().optional(),
          ownerName: z.string(),
          /** What the owner's computer is called. */
          computer: z.string()
        })
        .optional()
    })
    .refine((move) => move.installationId !== move.targetInstallationId)
)
export type BotMoveIdentity = z.infer<typeof BotMoveIdentity>

/** Whose Orca Cloud the new computer asks. */
export const takerOf = ({ account, taker }: BotMoveIdentity): string => taker?.account ?? account

/** The offer of a bot here to one person of its team. `installationId`: this computer. `ended`: taken back, and the
 *  cloud may not know it yet. */
export type BotOwnerOffer = {
  offerId: string
  /** Whose offer it is at the cloud. */
  accountId: string
  orgId: string
  orgName?: string
  to: string
  installationId: string
  ended?: true
}

/** What a person reads who writes to it meanwhile. */
export const BOT_IS_MOVING = 'This bot is moving to another computer. Try again in a moment.'
/** The same where it may also wait for its new owner. */
export const BOT_IS_UNAVAILABLE = 'This bot is unavailable. Please try again later.'

/** What the cloud last called a bot that ever moved, for the account it was asked as. `deleted`: a person
 *  deleted the bot here. */
export type BotMark = { account: string; mark: string; deleted?: true }

/** What the computer a bot leaves has saved about it, by bot. `locked`: nothing starts in it by itself.
 *  `open`: the other computer may have it. `gone`: it has, and `bot` is the record that stayed. */
export type BotDeparture = {
  move: BotMoveIdentity
  state: 'locked' | 'open' | 'gone'
  /** What the other computer is called. */
  label?: string
  bot?: Bot
  /** The locks of its chats are over. */
  chatsEnded?: true
  /** What was changed here after the last copy, so the other computer doesn't have it. Null: nobody could
   *  compare. */
  left?: BotMoveLeft | null
}

/** Whose a bot still is on a computer that somebody else signed in to, who said they take its bots over. */
export type BotOldOwner = {
  accountId: string
  name: string
  /** The team it was shared with, whose admin takes it. */
  orgId: string
  orgName?: string | undefined
  /** The account that said so. */
  to: string
  /** The page they said it on named this bot. One it didn't name only rests. */
  named: boolean
  /** Names this one hand-over, so asking again gets the same answer. */
  moveId: string
  /** `said`: the cloud surely hasn't given it. `asked`: it may have. `given`: it has; what Orca holds for the
   *  old owner is still open. `rests`: it doesn't give it. */
  phase: 'said' | 'asked' | 'given' | 'rests'
}

/** What the desktop that drove a move still has to do once the bot has moved. Null: this computer. */
export type BotHandOver = {
  move: BotMoveIdentity
  from: string | null
  to: string | null
  at: number
}

/** Paths in the bot's home, and the names of its records. */
export const BotMoveLeft = lazyZodSchema(() =>
  z.strictObject({ files: z.array(z.string()), records: z.array(z.string()) })
)
export type BotMoveLeft = z.infer<typeof BotMoveLeft>

/** A bot that lived here, and what the computer it moved to is called, where that is known. */
export type MovedAwayBot = Pick<Bot, 'id' | 'name'> & { label?: string | undefined }

export function departureOf(state: object, botId: string): BotDeparture | undefined {
  return Reflect.get(state, `botDeparture:${botId}`)
}

/** What the computer a bot moves to has saved about one move. Once decided it never changes. */
export type BotArrivalState = {
  move: BotMoveIdentity
  state: 'arriving' | 'arrived' | 'cancelled'
  /** The cloud was asked to give the bot to this computer. From then on only the cloud knows who has it. */
  asked?: true
  /** The move's own folder, here as long as something is left to do: the bot's home and its chats. */
  path?: string
  /** The bot until it is saved as one, which copy of its files is here, and its folder's name among the
   *  bots once that is chosen. */
  home?: { bot: Omit<Bot, 'folder' | 'folderWorkspaceId'>; copy?: number; folder?: string }
  /** Its chats not installed yet, each with the file in the move's folder that holds it. */
  chats?: ChatMoveCreateParams[]
  /** The bot went on from here since, which no later save takes back. If it is here again, another move
   *  brought it. */
  left?: true
}

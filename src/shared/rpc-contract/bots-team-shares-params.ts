// Sharing a bot with people by email, from its owner's Orca: Orca accounts and invites (Bot.shares).
import * as z from 'zod'
import {
  BOT_MAX_SHARES,
  BotShareEmailSchema,
  normalizeShareEmail
} from '../bots/sharing/bot-team-shares'
import { BOT_SHARE_LEVELS } from '../bots/sharing/bot-share-role'
import { requiredString } from './rpc-param-primitives'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

const BotId = requiredString('Missing bot')

export const BotTeamSharesAdd = lazyZodSchema(() =>
  z.object({
    botId: BotId,
    emails: z
      .array(z.string().transform(normalizeShareEmail).pipe(BotShareEmailSchema))
      .min(1)
      .max(BOT_MAX_SHARES)
  })
)

export const BotTeamSharesRemove = lazyZodSchema(() =>
  z.object({
    botId: BotId,
    shareId: requiredString('Missing share')
  })
)

/** Makes somebody on the list a Member or an Admin. */
export const BotTeamSharesSetLevel = lazyZodSchema(() =>
  BotTeamSharesRemove.extend({ level: z.enum(BOT_SHARE_LEVELS) })
)

/** Takes back what the owner asked somebody with `askOwner`, or is that person's no. */
export const BotTeamSharesEndOwnerAsk = lazyZodSchema(() =>
  z.object({ botId: BotId, offerId: z.string().min(1) })
)

/** `seen`: the offer that the owner's window showed. Another one by now isn't replaced. */
export const BotTeamSharesAskOwner = lazyZodSchema(() =>
  BotTeamSharesRemove.extend({ seen: z.string().min(1).optional() })
)

/** The caller, the owner or somebody it is shared with, has seen the card about levels. */
export const BotTeamSharesLevelsSeen = lazyZodSchema(() => z.object({ botId: BotId }))

/** "Everyone on the team": reads it, or with `on` turns it on or off. */
export const BotTeamSharesEveryone = lazyZodSchema(() =>
  z.object({
    botId: BotId,
    on: z.boolean().optional(),
    /** The team the owner saw beside the switch; needed with `on`. */
    team: z.object({ orgId: z.string().min(1), ownerId: z.string().min(1) }).optional(),
    refresh: z.boolean().optional()
  })
)

/** Sends an invite's email again, or asks a declined account again. */
export const BotTeamSharesResend = lazyZodSchema(() =>
  BotTeamSharesRemove.extend({
    /** From Resend, which never asks again. Older clients leave it out of both. */
    emailOnly: z.boolean().optional()
  })
)

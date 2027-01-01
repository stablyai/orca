// Sharing a bot with people by email, from its owner's Orca: Orca accounts and invites (Bot.shares).
import * as z from 'zod'
import {
  BOT_MAX_SHARES,
  BotShareEmailSchema,
  normalizeShareEmail
} from '../bots/sharing/bot-team-shares'
import { BOT_SHARE_PAGE_PARTS } from '../bots/sharing/bot-share-page'
import { requiredString } from './rpc-param-primitives'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

const BotId = requiredString('Missing bot')

/** Also `bots.teamShares.addViewOnly`'s, a method of its own rather than a field here: an older host
 *  drops a field it doesn't know and would give full access. */
export const BotTeamSharesAdd = lazyZodSchema(() =>
  z.object({
    botId: BotId,
    emails: z
      .array(z.string().transform(normalizeShareEmail).pipe(BotShareEmailSchema))
      .min(1)
      .max(BOT_MAX_SHARES)
  })
)

/** Shows or hides one part of the page view-only people read. */
export const BotTeamSharesSetPage = lazyZodSchema(() =>
  z.object({ botId: BotId, part: z.enum(BOT_SHARE_PAGE_PARTS), shown: z.boolean() })
)

/** The page a view-only person reads, of the bot shared with them. */
export const BotSharePageRead = lazyZodSchema(() => z.object({ botId: BotId }))

export const BotTeamSharesRemove = lazyZodSchema(() =>
  z.object({
    botId: BotId,
    shareId: requiredString('Missing share')
  })
)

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

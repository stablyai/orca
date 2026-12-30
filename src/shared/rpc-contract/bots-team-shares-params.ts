// Sharing a bot with people by email, from its owner's Orca: Orca accounts and invites (Bot.shares).
import * as z from 'zod'
import {
  BOT_MAX_SHARES,
  BotShareEmailSchema,
  normalizeShareEmail
} from '../bots/sharing/bot-team-shares'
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

/** Sends an invite's email again, or asks a declined account again. */
export const BotTeamSharesResend = lazyZodSchema(() =>
  BotTeamSharesRemove.extend({
    /** From Resend, which never asks again. Older clients leave it out of both. */
    emailOnly: z.boolean().optional()
  })
)

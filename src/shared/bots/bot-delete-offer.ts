// The card a bot shows with `orca bot delete --offer`: the impact of deleting it, and the one
// button only its owner can press. `bots.delete` refuses every agent caller and requires the card's
// offer id and fingerprint, so a bot can never delete another bot.
import * as z from 'zod'
import type { AgentJournalPlainStatusItem } from '../agent-session/journal/agent-session-journal-types'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const BOT_DELETE_OFFER_PRESENTATION = 'bot-delete-offer'
export const BOT_DELETE_OFFER_MAX_WORKTREES = 200
export const BOT_DELETE_OFFER_MAX_WORKERS = 200
export const BOT_DELETE_OFFER_MAX_ITEMS = 100

export const BotDeleteOfferWorktreeSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1),
    name: z.string(),
    path: z.string(),
    branch: z.string(),
    /** The latest agent there, as words; null when none was recorded. */
    agent: z.string().nullable(),
    terminals: z.number().int().nonnegative(),
    active: z.boolean()
  })
)

export const BotDeleteOfferWorkerSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1),
    title: z.string(),
    state: z.string(),
    workspace: z.string().nullable()
  })
)

export const BotDeleteOfferItemSchema = lazyZodSchema(() =>
  z.object({
    number: z.number().int().positive(),
    title: z.string(),
    status: z.string()
  })
)

export const BotDeleteOfferSchema = lazyZodSchema(() =>
  z.object({
    botId: z.string().min(1),
    botName: z.string().min(1),
    hostId: z.string().min(1),
    offerId: z.string().min(1),
    /** The preview fingerprint the host recomputes before deleting. */
    fingerprint: z.string().min(1),
    deleteHome: z.boolean(),
    homePath: z.string(),
    worktrees: z.array(BotDeleteOfferWorktreeSchema).max(BOT_DELETE_OFFER_MAX_WORKTREES),
    workers: z.array(BotDeleteOfferWorkerSchema).max(BOT_DELETE_OFFER_MAX_WORKERS),
    items: z.array(BotDeleteOfferItemSchema).max(BOT_DELETE_OFFER_MAX_ITEMS),
    chats: z.object({
      open: z.number().int().nonnegative(),
      closed: z.number().int().nonnegative()
    }),
    coverage: z.object({
      chats: z.boolean(),
      worktrees: z.boolean(),
      workers: z.boolean(),
      items: z.boolean(),
      worktreesComplete: z.boolean(),
      /** What could not be read completely; empty when every read succeeded. */
      missing: z.array(z.string()).max(8)
    }),
    createdAt: z.number()
  })
)

export type BotDeleteOffer = z.infer<typeof BotDeleteOfferSchema>

/** The line a client that can't draw the card shows instead. */
export function botDeleteOfferText(offer: BotDeleteOffer): string {
  const home = offer.deleteHome ? 'Its home folder will be deleted.' : 'Its home folder stays.'
  const worktrees =
    offer.coverage.worktrees && offer.coverage.worktreesComplete
      ? offer.worktrees.length === 0
        ? 'No linked worktrees.'
        : `${offer.worktrees.length} linked worktree(s) stay.`
      : 'The linked worktree list could not be read completely.'
  const incomplete =
    offer.coverage.missing.length === 0
      ? ''
      : ` Impact reads are incomplete: ${offer.coverage.missing.join(', ')}.`
  return `${offer.botName} can be deleted. ${home} ${worktrees}${incomplete} Only its owner can approve this from the card.`
}

export function botDeleteOfferBody(
  offer: BotDeleteOffer
): AgentJournalPlainStatusItem & { botDeleteOffer: BotDeleteOffer } {
  return {
    kind: 'status',
    text: botDeleteOfferText(offer),
    presentation: BOT_DELETE_OFFER_PRESENTATION,
    botDeleteOffer: offer
  }
}

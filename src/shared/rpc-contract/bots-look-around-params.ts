import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  LOOK_AROUND_EVERY_CHOICES,
  LOOK_AROUND_FOCUS_MAX_LENGTH,
  SUGGESTION_LIMITS
} from '../bots/look-around/bot-look-around'
import { LookAroundTimeZoneSchema } from '../bots/look-around/bot-look-around-custom'
import { TidyUpTimeSchema } from '../bots/soul-memory/bot-tidy-up'
import { OFFER_SOURCES } from '../bots/connectors/bot-connector-offer'
import { OptionalString, requiredString } from './rpc-param-primitives'

const text = (max: number, missing: string) => z.string().trim().min(1, missing).max(max)

/** One next step a look-around run suggests. */
export const BotSuggestion = lazyZodSchema(() =>
  z.object({
    title: text(SUGGESTION_LIMITS.title, 'Missing title'),
    why: text(SUGGESTION_LIMITS.why, 'Missing why'),
    ask: text(SUGGESTION_LIMITS.ask, 'Missing ask'),
    link: z
      .string()
      .trim()
      .max(2048)
      .refine((value) => /^https?:\/\//i.test(value), 'The link must be an http(s) URL')
      .optional()
  })
)

/** `orca bot suggest`, from a look-around run: the host knows the run by its chat. */
export const BotSuggest = lazyZodSchema(() =>
  BotSuggestion.extend({ callerSessionId: requiredString('Run this from a look-around run.') })
)

/** Start or Dismiss one Up next suggestion. */
export const BotSuggestionAct = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot id'),
    suggestionId: requiredString('Missing suggestion id')
  })
)

/** Settings' Look now, and a new bot's onboarding: start a look without waiting for its hours. */
export const BotLookNow = lazyZodSchema(() => z.object({ botId: requiredString('Missing bot id') }))

/** The owner saw the bot's Up next: what it lists stops counting as new. */
export const BotUpNextSeen = lazyZodSchema(() =>
  z.object({ botId: requiredString('Missing bot id') })
)

/** `orca bot look-around set`: the bot changes its own Look around when its owner asks in chat. */
export const BotLookAroundSet = lazyZodSchema(() =>
  z.object({
    /** Absent: the bot whose chat ran the command. */
    botId: OptionalString,
    callerSessionId: OptionalString,
    on: z.boolean().optional(),
    // `custom` runs the hours below, or the saved ones; a preset turns them off.
    every: z.enum([...LOOK_AROUND_EVERY_CHOICES, 'custom']).optional(),
    weekdaysOnly: z.boolean().optional(),
    focus: z.string().trim().max(LOOK_AROUND_FOCUS_MAX_LENGTH).optional(),
    /** Only the named parts change; the host checks the result (see `lookAroundCustomProblem`). */
    custom: z
      .object({
        intervalMinutes: z.number().int().optional(),
        from: TidyUpTimeSchema.optional(),
        to: TidyUpTimeSchema.optional()
      })
      .optional(),
    /** The zone the hours are read in; absent keeps the one saved. */
    timeZone: LookAroundTimeZoneSchema.optional()
  })
)

export type BotLookAroundSetParams = z.infer<typeof BotLookAroundSet>

/** `orca bot connectors --offer`: the bot asks Orca to show its owner a Connect card in this chat. */
export const BotConnectorOffer = lazyZodSchema(() =>
  z
    .object({
      callerSessionId: requiredString('Run this from your chat.'),
      source: z.enum(OFFER_SOURCES),
      workspace: z.string().trim().min(1).max(200).optional()
    })
    .refine((offer) => offer.source !== 'google' || offer.workspace === undefined, {
      message: 'Google takes no --workspace.',
      path: ['workspace']
    })
)

export const BotConnectors = lazyZodSchema(() =>
  z.object({
    callerSessionId: requiredString("Run this from a bot's chat.")
  })
)

/** How a bot request on a card in the owner's chat stands. */
export const BotRequestOutcomeParams = lazyZodSchema(() =>
  z.object({
    messageId: requiredString('Missing messageId'),
    /** Asked of an agent on a paired computer: read from this host's own record of the ask. */
    onClient: z.boolean().optional()
  })
)

/** Read a bot's Tidy-up, or start one now. */
export const BotTidyUpAct = lazyZodSchema(() =>
  z.object({ botId: requiredString('Missing bot id') })
)

/** Undo the tidy-up the owner reviewed, by its History row; a newer one is never undone in its place. */
export const BotTidyUpUndo = lazyZodSchema(() =>
  z.object({
    botId: requiredString('Missing bot id'),
    rowId: requiredString('Missing row id')
  })
)

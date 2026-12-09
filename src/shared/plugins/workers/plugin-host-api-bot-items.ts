import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { BOT_ITEM_LIMITS, BOT_ITEM_STATUSES } from '../../bots/bot-items'
import { isPluginPlainLine } from './plugin-host-api-workspace-methods'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/** Host API 1.11: answer a bot item's open Needs you question as the host owner. */

const botItemAnswerParams = lazyZodSchema(() =>
  z
    .strictObject({
      /** The bot whose item it is, by id or name. */
      bot: z.string().trim().min(1).max(200),
      /** The item number (e.g. `"42"`) or uid. */
      item: z.string().trim().min(1).max(200),
      /** The open Needs you question's event id (e.g. `"e41"`). Refused if stale or no longer Needs you. */
      questionEventId: z.string().trim().min(1).max(128),
      /** Quick-reply option label(s) to pick (or `"<question> → <label>"` for multi-question asks). */
      replies: z.array(z.string().trim().min(1).max(700)).min(1).max(20).optional(),
      /** Owner reply text, alone or alongside `replies`. */
      text: z.string().max(BOT_ITEM_LIMITS.text).optional(),
      /** Client-supplied idempotency key; a matching retry returns the recorded answer without duplicating it. Keys are scoped to this plugin. */
      idempotencyKey: z
        .string()
        .trim()
        .min(1)
        .max(128)
        .refine(isPluginPlainLine, 'idempotencyKey must be plain text')
        .optional()
    })
    .refine(
      (value) =>
        (value.replies !== undefined && value.replies.length > 0) || Boolean(value.text?.trim()),
      'provide replies, text, or both'
    )
)

const botItemAnswerResult = lazyZodSchema(() =>
  z.object({
    itemUid: z.string().min(1),
    itemNumber: z.number().int().positive(),
    status: z.enum(BOT_ITEM_STATUSES),
    eventId: z.string().min(1),
    /** True when the idempotency key matched an already-recorded answer and nothing new was written. */
    replayed: z.boolean()
  })
)

export const PLUGIN_BOT_ITEMS_API = {
  'bots.answerItem': spec({
    summary:
      'Answers a bot item\'s open Needs you question as the host owner, moving the item back to In progress and delivering item mail to wake the bot. Refuses with `conflict` if the item is closed, no longer Needs you, or `questionEventId` no longer matches. When two open questions offer the same label, pass "<question> → <label>" in `replies`. Pass `idempotencyKey` so retries return the recorded answer without duplicating events or mail.',
    since: 11,
    scope: 'desktop',
    capability: 'bots:answer',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: botItemAnswerParams,
    result: botItemAnswerResult
  })
}

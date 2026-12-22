// Schemas for a bot's fallback entries: lenient as saved, strict as sent.
import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { BOT_AGENTS } from './bot-agents'
import { FALLBACK_AGENTS_MAX } from '../settings/shared-fallback-agents'
import {
  fallbackEffortOffered,
  fallbackEntryKey,
  fallbackModelRefusal
} from '../settings/fallback-agent-entries'

const EntryShape = () =>
  z.object({
    agent: z.enum(BOT_AGENTS),
    model: z.string().min(1).max(512).optional(),
    effort: z.string().min(1).max(64).optional()
  })

/** As saved: readers normalize it, so a malformed value reads as unset rather than losing the bot. */
export const SavedBotFallbackEntriesSchema = lazyZodSchema(() => z.array(EntryShape()))

/** As sent: each model belongs to its agent, each effort is one that model offers, no repeats. */
export const BotFallbackEntriesUpdateSchema = lazyZodSchema(() =>
  z
    .array(EntryShape().strict())
    .max(FALLBACK_AGENTS_MAX)
    .superRefine((entries, ctx) => {
      for (const entry of entries) {
        const refusal = entry.model
          ? fallbackModelRefusal(entry.agent, entry.model)
          : entry.effort
            ? 'An effort needs a model.'
            : undefined
        const effortRefusal =
          entry.model &&
          entry.effort &&
          !fallbackEffortOffered(entry.agent, entry.model, entry.effort)
            ? `${entry.agent} model "${entry.model}" does not offer effort "${entry.effort}".`
            : undefined
        if (refusal || effortRefusal) {
          ctx.addIssue({ code: 'custom', message: (refusal ?? effortRefusal)! })
        }
      }
      if (new Set(entries.map(fallbackEntryKey)).size !== entries.length) {
        ctx.addIssue({ code: 'custom', message: 'List each agent and model once.' })
      }
    })
)

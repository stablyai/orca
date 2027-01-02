// worker-start's fallback entries: each model belongs to its agent and each effort is one it offers.
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { WORKER_FALLBACK_AGENTS_MAX } from './worker-agent-fallback'
import {
  fallbackEffortOffered,
  fallbackModelRefusal
} from '../../bots/fallback/fallback-agent-entries'

export const WorkerFallbackEntriesSchema = lazyZodSchema(() =>
  z
    .array(
      z
        .object({
          agent: z.string().min(1).max(64),
          model: z.string().min(1).max(512).optional(),
          effort: z.string().min(1).max(64).optional()
        })
        .strict()
        .superRefine((entry, ctx) => {
          const refusal = entry.model
            ? fallbackModelRefusal(entry.agent, entry.model)
            : entry.effort
              ? 'An effort needs a model.'
              : undefined
          if (refusal) {
            ctx.addIssue({ code: 'custom', message: refusal })
          } else if (
            entry.model &&
            entry.effort &&
            !fallbackEffortOffered(entry.agent, entry.model, entry.effort)
          ) {
            ctx.addIssue({
              code: 'custom',
              message: `${entry.agent} model "${entry.model}" does not offer effort "${entry.effort}".`
            })
          }
        })
    )
    .max(WORKER_FALLBACK_AGENTS_MAX)
)

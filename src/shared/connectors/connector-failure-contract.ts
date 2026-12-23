import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Why the agent couldn't do what was asked, from its own typed signals (unconfirmed: lost across a
 *  restart); a cloud that predates it drops it, and one that doesn't know the category reads it as
 *  agent_error. */
export const CONNECTOR_FAILURE_CATEGORIES = [
  'signed_out',
  'usage_limit',
  'not_set_up',
  'folder_missing',
  'agent_error',
  'unconfirmed'
] as const
export type ConnectorFailureCategory = (typeof CONNECTOR_FAILURE_CATEGORIES)[number]

/** What kind of agent_error it was, from the agent's typed signals; `other` when they don't say.
 *  A code only: the agent's own words never leave the machine. */
export const CONNECTOR_FAILURE_CAUSES = [
  'unavailable',
  'overloaded',
  'connection_lost',
  'model_unavailable',
  'other'
] as const
export type ConnectorFailureCause = (typeof CONNECTOR_FAILURE_CAUSES)[number]

export const ConnectorFailure = lazyZodSchema(() =>
  z.object({
    category: z.enum(CONNECTOR_FAILURE_CATEGORIES),
    /** The agent's display name, e.g. "Codex". */
    agentName: z.string().optional(),
    /** Only what the agent said: which limit, and when it resets (epoch ms). `model` names the
     *  model family a `weeklyModel` limit counts against, e.g. "Fable". */
    usageLimit: z
      .object({
        window: z.string().optional(),
        resetsAt: z.number().optional(),
        model: z.string().optional()
      })
      .optional(),
    /** This machine's IANA time zone, for sources that can't show a time in each reader's clock. */
    timeZone: z.string().optional(),
    cause: z.enum(CONNECTOR_FAILURE_CAUSES).optional().catch(undefined),
    /** The HTTP error the agent's service answered with, beside unavailable and overloaded. */
    httpStatus: z.number().int().min(400).max(599).optional().catch(undefined)
  })
)
export type ConnectorFailure = z.infer<typeof ConnectorFailure>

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

// Only complete public messages can cross the chat boundary.
export const CONNECTOR_PROVIDER_ERRORS = [
  'API Error: 429 Too Many Requests',
  'API Error: 500 Internal Server Error',
  'API Error: 502 Bad Gateway',
  'API Error: 503 Service Unavailable',
  'API Error: 503 All accounts are temporarily unavailable',
  'API Error: 503 All accounts are temporarily unavailable.',
  'API Error: 504 Gateway Timeout',
  'API Error: 529 Overloaded'
] as const

export function publicProviderError(value: unknown) {
  return CONNECTOR_PROVIDER_ERRORS.find((message) => message === value)
}

export const ConnectorFailure = lazyZodSchema(() =>
  z.object({
    category: z.enum(CONNECTOR_FAILURE_CATEGORIES),
    providerError: z.enum(CONNECTOR_PROVIDER_ERRORS).optional().catch(undefined),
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
    timeZone: z.string().optional()
  })
)
export type ConnectorFailure = z.infer<typeof ConnectorFailure>

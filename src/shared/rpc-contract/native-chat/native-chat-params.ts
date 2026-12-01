import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isClipboardTextByteLengthOverLimit } from '../../clipboard/clipboard-text'
import type { AgentType } from '../../agent-status/contracts/agent-status-types'

// Expose the same transcript readers over RPC for paired mobile/web native chat.

export const NativeChatSession = lazyZodSchema(() =>
  z.object({
    agent: z
      .unknown()
      .transform((v) => (typeof v === 'string' ? v : ''))
      .pipe(z.string().min(1, 'Missing agent'))
      .transform((v) => v as AgentType),
    sessionId: z
      .unknown()
      .transform((v) => (typeof v === 'string' ? v : ''))
      .pipe(z.string().min(1, 'Missing session id')),
    // Clamp history windows so paging past the cap stops cleanly instead of failing “load earlier”.
    limit: z
      .number()
      .int()
      .positive()
      .transform((value) => Math.min(value, MOBILE_NATIVE_CHAT_MAX_WINDOW))
      .optional(),
    // Use the same cleanup token for registration/unsubscribe; absent retains legacy agent:sessionId keys.
    subscriptionId: z.string().min(1).optional(),
    // Hook transcript paths locate files when provider session IDs no longer name them; optional for old clients.
    transcriptPath: z.string().min(1).optional(),
    // Gate pending snapshots: legacy clients mistake them for settled empty history and overwrite retention/unblock drafts.
    capabilities: z
      .object({
        transcriptPending: z.literal(1).optional(),
        transcriptSourceOrder: z.literal(1).optional()
      })
      .optional(),
    beforeOffset: z.number().int().nonnegative().optional(),
    // The newest row the client holds; a value this host can't read means no resume, not a failed subscribe.
    resumeAfter: z
      .object({
        id: z.string().min(1),
        transcriptOrder: z.number(),
        timestamp: z.number().nullable()
      })
      .optional()
      .catch(undefined)
  })
)

export type NativeChatResumePoint = NonNullable<z.infer<typeof NativeChatSession>['resumeAfter']>

export const NativeChatUnsubscribe = lazyZodSchema(() =>
  z.object({
    subscriptionId: z.string().min(1).optional()
  })
)

export const MOBILE_NATIVE_CHAT_MAX_WINDOW = 2000

const NativeChatFindPositionParams = lazyZodSchema(() =>
  z.object({
    entryId: z.string().min(1),
    occurrence: z.number().int().nonnegative(),
    sequence: z.number().int().nonnegative().optional()
  })
)

/** Finds a query in a chat's whole transcript on the host that runs its agent. */
export const NativeChatFindInputParams = lazyZodSchema(() =>
  z.object({
    query: z
      .string()
      .min(1)
      .max(2048)
      .refine(
        (value) => value.trim().length > 0 && !isClipboardTextByteLengthOverLimit(value, 2048)
      ),
    start: NativeChatFindPositionParams.optional(),
    offset: z.number().int().optional(),
    index: z.number().int().nonnegative().optional()
  })
)

export const StructuredNativeChatFind = lazyZodSchema(() =>
  z.object({
    sessionId: z.string().min(1).max(512),
    input: NativeChatFindInputParams
  })
)

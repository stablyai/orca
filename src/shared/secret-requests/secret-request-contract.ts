import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const SECRET_REQUEST_SCOPES = ['project', 'bot', 'once'] as const
export type SecretRequestScope = (typeof SECRET_REQUEST_SCOPES)[number]

/** Env-var shaped, so the value can be handed over as `NAME=value`. */
export const SECRET_REQUEST_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/

export const SECRET_REQUEST_VALUE_MAX_LENGTH = 64 * 1024
export const SECRET_REQUEST_WAIT_DEFAULT_MS = 10 * 60_000
export const SECRET_REQUEST_WAIT_MAX_MS = 60 * 60_000
export const SECRET_VERIFY_TRIES = 3

const ID = lazyZodSchema(() => z.string().trim().min(1).max(200))

export const SecretRequestCreateParams = lazyZodSchema(() =>
  z.object({
    name: z.string().trim().regex(SECRET_REQUEST_NAME_PATTERN),
    why: z.string().trim().min(1).max(500),
    /** `set` seals the answer for later `verify` requests, which compare and keep nothing. Scopes,
     *  not flags, so an older host refuses them instead of handing the value over. */
    scope: z.enum([...SECRET_REQUEST_SCOPES, 'verify', 'set']).default('project'),
    projectId: ID.optional(),
    worktreeId: z.string().max(4000).optional(),
    callerSessionId: ID.optional(),
    timeoutMs: z.number().int().positive().max(SECRET_REQUEST_WAIT_MAX_MS).optional()
  })
)
export type SecretRequestCreateParams = z.infer<typeof SecretRequestCreateParams>

/** Only the requester holds `claim`; the cards a person sees never carry it. */
export const SecretRequestWaitParams = lazyZodSchema(() =>
  z.object({
    requestId: ID,
    claim: ID,
    timeoutMs: z.number().int().positive().max(SECRET_REQUEST_WAIT_MAX_MS).optional()
  })
)

export const SecretRequestCancelParams = lazyZodSchema(() => z.object({ requestId: ID, claim: ID }))

export const SecretRequestRespondParams = lazyZodSchema(() =>
  z.discriminatedUnion('decision', [
    z.object({
      requestId: ID,
      decision: z.literal('provide'),
      value: z
        .string()
        .min(1)
        .max(SECRET_REQUEST_VALUE_MAX_LENGTH)
        // An environment variable can't hold NUL, and a failed spawn would echo the value.
        .refine((value) => !value.includes('\0'), "A secret value can't contain a NUL character.")
    }),
    z.object({ requestId: ID, decision: z.literal('decline') })
  ])
)
export type SecretRequestRespondParams = z.infer<typeof SecretRequestRespondParams>

export const SecretRequestsSubscribeParams = lazyZodSchema(() => z.object({}).optional())

/** Ends one stream on the caller's connection, named by the request that opened it. */
export const SecretRequestsUnsubscribeParams = lazyZodSchema(() => z.object({ subscriptionId: ID }))

/** What a person sees: who asks, for what and why; never a value. */
export const SecretRequestCard = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    name: z.string(),
    why: z.string(),
    scope: z.enum(SECRET_REQUEST_SCOPES),
    /** Where a kept value is saved: the project's name, also for a bot's request. */
    keptIn: z.string().nullable(),
    /** The asking bot, else the workspace it says it runs in; reported by the caller, so a hint. */
    askedFrom: z.string().optional(),
    /** Set on a verify-only request: the answer is compared on the host, never kept. */
    verify: z.object({ triesLeft: z.number().int().nonnegative() }).optional(),
    /** Set on `orca secret set`: the answer is sealed as the value verify requests compare with. */
    setsVerifyValue: z.literal(true).optional(),
    createdAt: z.number(),
    expiresAt: z.number()
  })
)
export type SecretRequestCard = z.infer<typeof SecretRequestCard>

export const SecretRequestsFrame = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('snapshot'), requests: z.array(SecretRequestCard) }),
    z.object({ type: z.literal('end') })
  ])
)
export type SecretRequestsFrame = z.infer<typeof SecretRequestsFrame>

export type SecretRequestOutcome =
  /** `file` holds the value, readable only by this host's user. */
  | { state: 'provided'; file: string }
  | { state: 'declined' }
  | { state: 'expired' }
  | { state: 'cancelled' }
  /** Verify-only: whether the answer equalled the sealed value, after `tries` answers. */
  | { state: 'matched'; tries: number }
  | { state: 'mismatched'; tries: number }
  /** `orca secret set`: the answer was sealed for verify requests. */
  | { state: 'set' }

export type SecretRequestWaitResult = { state: 'pending' } | SecretRequestOutcome

/** `retry`: a wrong verify answer with tries left; the card stays open. */
export type SecretRequestRespondState = SecretRequestOutcome['state'] | 'retry'

export type SecretRequestCreateResult = { requestId: string; claim: string; expiresAt: number }

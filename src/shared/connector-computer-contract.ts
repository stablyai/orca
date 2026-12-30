// Mirror of cloud/packages/connector-contract/src/computer-messages.ts for the computer and the phone app.
// Copies, not imports: the CLI compiles src/shared with rootDir src, so it can't reach cloud files.
import * as z from 'zod'
import { CONNECTOR_PATHS } from './connectors/connector-cloud-paths'
import { lazyZodSchema } from './schema/lazy-zod-schema'

const MAX_COMPUTERS = 100
const MAX_OPEN_REQUESTS = 20
export const MAX_REMOVED_SESSIONS = 200

const Id = lazyZodSchema(() => z.string().regex(/^[A-Za-z0-9_-]{1,128}$/))
const Name = lazyZodSchema(() => z.string().min(1).max(200))
const Time = lazyZodSchema(() => z.number().int().nonnegative())
const PhonePass = lazyZodSchema(() => z.string().min(1).max(4096))
export const SessionId = lazyZodSchema(() => z.string().min(1).max(256))
// wss only; plain ws only to loopback, for local runs (the contract's WakeUrlSchema).
const WakeUrl = lazyZodSchema(() =>
  z
    .url()
    .max(2048)
    .refine((url) => /^wss:|^ws:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/?#]|$)/i.test(url))
)
const Reason = lazyZodSchema(() => z.string().min(1).max(64))
// Canonical padded base64 of 32 bytes (the contract's CANONICAL_KEY_B64).
const PublicKey = lazyZodSchema(() => z.string().regex(/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/))

/** Why a computer can't be opened; a reader shows a code it doesn't know as failed. */
export type ComputerRefusal =
  | 'company_rule'
  | 'phone_removed'
  | 'not_this_account'
  | 'failed'
  | 'expired'
  | 'bad_pass'
  | 'pass_expired'

/** PUT `${computers}/this`: this computer, as the account's phones list it. */
export type ComputerRegisterRequest = {
  v: 1
  name: string
  platform: string
  publicKey: string
  unavailable?: ComputerRefusal
}

export const PendingComputerOpenSchema = lazyZodSchema(() =>
  z.object({
    requestId: Id,
    accountId: z.string().min(1).max(128),
    sessionId: SessionId,
    sealKey: PublicKey,
    phonePass: PhonePass.optional().catch(undefined),
    deviceName: Name.optional(),
    expiresAt: Time
  })
)
export type PendingComputerOpen = z.infer<typeof PendingComputerOpenSchema>

export const ComputerRegisterSchema = lazyZodSchema(() =>
  z.object({
    v: z.literal(1),
    serverNow: Time,
    // One this computer can't read is skipped.
    openRequests: z
      .array(z.unknown())
      .max(MAX_OPEN_REQUESTS)
      .transform((asks) =>
        asks.flatMap((ask) => PendingComputerOpenSchema.safeParse(ask).data ?? [])
      ),
    removedSessionIds: z.array(SessionId).max(MAX_REMOVED_SESSIONS),
    // Teammates' phones, let into a shared agent; an older cloud leaves it out, which is not empty. Read
    // by its own reader (teammate-phones.ts), so a broken one never costs the rest of the answer.
    removedShareSessionIds: z.unknown().optional(),
    wake: z
      .object({
        wakeUrl: WakeUrl,
        safetyPollMs: z.number().int().min(30_000).max(240_000)
      })
      .optional()
      .catch(undefined)
  })
)

const ListedComputerSchema = lazyZodSchema(() =>
  z.object({
    computerId: Id,
    name: Name,
    platform: z.string().min(1).max(32),
    publicKey: PublicKey,
    unavailable: Reason.optional(),
    online: z.boolean(),
    // Unreadable, it must not cost the row.
    lastActiveAt: Time.optional().catch(undefined)
  })
)

export type ListedComputer = z.infer<typeof ListedComputerSchema>

const KeyedRowSchema = lazyZodSchema(() => z.object({ publicKey: PublicKey }))

/**
 * GET `${computers}`, by a phone. `unreadableKeys` are on the account though the rest of their row can't
 * be read; `complete` is false when not even the key can, as then one more computer is on it.
 */
export const ComputersSchema = lazyZodSchema(() =>
  z
    .object({
      v: z.literal(1),
      serverNow: Time,
      computers: z.array(z.unknown()).max(MAX_COMPUTERS)
    })
    .transform(({ serverNow, computers: rows }) => {
      const computers = rows.flatMap((row) => ListedComputerSchema.safeParse(row).data ?? [])
      const keys = rows.flatMap((row) => KeyedRowSchema.safeParse(row).data?.publicKey ?? [])
      const readable = new Set(computers.map((one) => one.publicKey))
      return {
        serverNow,
        computers,
        unreadableKeys: keys.filter((key) => !readable.has(key)),
        complete: keys.length === rows.length
      }
    })
)
export type ComputersAnswer = z.infer<typeof ComputersSchema>

/** POST `${computers}/<computer id>/open`, by a phone. */
export type ComputerOpenAsk = { v: 1; sealKey: string; phonePass?: string; deviceName?: string }
export const ComputerOpenAskedSchema = lazyZodSchema(() =>
  z.object({ requestId: Id, serverNow: Time, expiresAt: Time.optional() })
)

/** PUT `${computers}/opens/<request id>`, by the computer. */
export type ComputerOpenAnswer =
  | { v: 1; state: 'opened'; sealedCode: string }
  | { v: 1; state: 'refused'; reason: ComputerRefusal }

/** GET the same path, by the phone that asked. */
export const ComputerOpenStateSchema = lazyZodSchema(() =>
  z.discriminatedUnion('state', [
    z.object({ v: z.literal(1), state: z.literal('waiting') }),
    z.object({
      v: z.literal(1),
      state: z.literal('opened'),
      sealedCode: z
        .string()
        .min(1)
        .max(8 * 1024)
    }),
    z.object({ v: z.literal(1), state: z.literal('refused'), reason: Reason })
  ])
)

export const THIS_COMPUTER_PATH = `${CONNECTOR_PATHS.computers}/this`

export function computerOpenPath(requestId: string): string {
  return `${CONNECTOR_PATHS.computers}/opens/${encodeURIComponent(requestId)}`
}

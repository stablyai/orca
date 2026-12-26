import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const EpochMsSchema = lazyZodSchema(() =>
  z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
)

// Use standard Authorization Bearer so iOS/Android HTTP stacks strip credentials on cross-origin redirects.
export const RELAY_PHONE_AUTH_HEADER = 'authorization'
export const encodeRelayPhoneAuthHeader = (credential: string): string => `Bearer ${credential}`
export const RELAY_PHONE_E2EE_HELLO_HEADER = 'x-orca-e2ee-hello'
export const RELAY_HOST_DATA_TICKET_HEADER = 'x-orca-host-data-ticket'
export const RELAY_HOST_DATA_GENERATION_HEADER = 'x-orca-host-data-generation'
export const RELAY_HOST_DATA_E2EE_READY_HEADER = 'x-orca-e2ee-ready'
export const RELAY_HOST_DATA_ATTACHED_HEADER = 'x-orca-data-attached'
export const RELAY_HOST_DATA_E2EE_READY_FORWARDED_HEADER = 'x-orca-e2ee-ready-forwarded'

export const RelayPhoneHelloSchema = lazyZodSchema(() =>
  z.union([
    z
      .object({
        type: z.literal('relay-hello'),
        ok: z.literal(false),
        code: z.number().int().min(4000).max(4999)
      })
      .strict(),
    z
      .object({
        type: z.literal('relay-hello'),
        ok: z.literal(true),
        credentialKind: z.literal('invite'),
        leaseExpiresAt: EpochMsSchema,
        e2eeHelloForwarded: z.boolean().optional()
      })
      .strict(),
    z
      .object({
        type: z.literal('relay-hello'),
        ok: z.literal(true),
        credentialKind: z.literal('resume'),
        leaseExpiresAt: EpochMsSchema,
        acceptedCredentialVersion: z.number().int().positive(),
        acceptedAs: z.enum(['current', 'grace']),
        resumeExpiresAt: EpochMsSchema,
        graceExpiresAt: EpochMsSchema.optional(),
        e2eeHelloForwarded: z.boolean().optional()
      })
      .strict()
  ])
)

export type RelayPhoneHello = z.infer<typeof RelayPhoneHelloSchema>

export const RelayMovedSchema = lazyZodSchema(() =>
  z
    .object({
      type: z.literal('relay-moved'),
      v: z.literal(1),
      cellUrl: z.string().refine((value) => {
        try {
          const parsed = new URL(value)
          return parsed.protocol === 'https:' && parsed.origin === value
        } catch {
          return false
        }
      }),
      assignmentEpoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
    })
    .strict()
)

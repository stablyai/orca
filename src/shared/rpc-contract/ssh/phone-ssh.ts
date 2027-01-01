import { z } from 'zod'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const PHONE_SSH_APPROVAL_MS = 90_000
export const PHONE_SSH_SESSION_MS = 5 * 60_000

// A literal account and DNS name or IPv4 address. Never accept ssh config aliases or options.
export const PhoneSshDestination = lazyZodSchema(() =>
  z
    .string()
    .max(320)
    .regex(/^[a-zA-Z_][a-zA-Z0-9._-]{0,62}@[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}(:[1-9][0-9]{0,4})?$/)
    .refine((value) => Number(value.split(':')[1] ?? 22) <= 65535)
)

const context = () =>
  z.object({
    destination: PhoneSshDestination,
    agent: z
      .string()
      .max(48)
      .regex(/^[a-zA-Z0-9_.-]+$/),
    task: z
      .string()
      .min(1)
      .max(160)
      .regex(/^[ -~]+$/)
  })

export const PhoneSshRun = lazyZodSchema(() =>
  context()
    .extend({
      phoneId: z.uuid(),
      pin: z.string().regex(/^[a-f0-9]{64}$/),
      command: z
        .string()
        .min(1)
        .max(8192)
        .refine((command) => !command.includes('\0'))
    })
    .strict()
)

export const PhoneSshIdentity = lazyZodSchema(() =>
  z.object({
    destination: PhoneSshDestination,
    hostKey: z.string().length(68),
    publicKey: z.string().length(140)
  })
)

export const PhoneSshControl = lazyZodSchema(() =>
  z.discriminatedUnion('action', [
    z.strictObject({ action: z.literal('read') }),
    z.strictObject({
      action: z.literal('prepare'),
      id: z.uuid(),
      identity: PhoneSshIdentity.strict()
    }),
    z.strictObject({
      action: z.literal('approve'),
      id: z.uuid(),
      signature: z.string().length(88)
    }),
    z.strictObject({ action: z.literal('stop'), id: z.uuid() })
  ])
)

export const PhoneSshProof = lazyZodSchema(() =>
  z.object({
    session: z.string().max(88),
    hostSignature: z.string().length(88),
    hostbound: z.boolean()
  })
)

export const PhoneSshView = lazyZodSchema(() => {
  const request = context().extend({
    id: z.uuid(),
    remainingMs: z.number().int().positive().max(PHONE_SSH_APPROVAL_MS)
  })
  return z.object({
    phoneId: z.uuid(),
    login: z
      .discriminatedUnion('phase', [
        request.extend({ phase: z.literal('waiting') }),
        request.extend({ phase: z.literal('verify'), proof: PhoneSshProof }),
        request.extend({
          phase: z.literal('approved'),
          remainingMs: z.number().int().positive().max(PHONE_SSH_SESSION_MS)
        })
      ])
      .nullable()
  })
})

export type PhoneSshRun = z.infer<typeof PhoneSshRun>
export type PhoneSshIdentity = z.infer<typeof PhoneSshIdentity>
export type PhoneSshControl = z.infer<typeof PhoneSshControl>
export type PhoneSshProof = z.infer<typeof PhoneSshProof>
export type PhoneSshView = z.infer<typeof PhoneSshView>
export type PhoneSshOutput = { stdoutBase64: string; stderrBase64: string; exitCode: number }

// Pin both keys before a phone can start OpenSSH, even if another client can reach its RPC port.
export function phoneSshPin(phoneId: string, identity: PhoneSshIdentity): string {
  return bytesToHex(
    sha256(JSON.stringify([phoneId, identity.destination, identity.hostKey, identity.publicKey]))
  )
}

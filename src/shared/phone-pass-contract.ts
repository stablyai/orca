// A signed-in phone shows this computer its newest pass, over its own encrypted connection: first on
// every connect, and after each refresh of its sign-in while connected. Until it has, any other call is
// refused with the error code phone_pass_required.
import * as z from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'

export const RENEW_PHONE_PASS_METHOD = 'pairing.renewPhonePass' as const

export const RenewPhonePassParamsSchema = lazyZodSchema(() =>
  z.object({ phonePass: z.string().min(1).max(4096) })
)

/** `reason` is a ComputerRefusal, or try_again: this computer can't tell yet. */
export const RenewPhonePassResultSchema = lazyZodSchema(() =>
  z.discriminatedUnion('state', [
    z.object({ v: z.literal(1), state: z.literal('ok') }),
    z.object({
      v: z.literal(1),
      state: z.literal('refused'),
      reason: z.string().min(1).max(64)
    })
  ])
)
export type RenewPhonePassResult = z.infer<typeof RenewPhonePassResultSchema>

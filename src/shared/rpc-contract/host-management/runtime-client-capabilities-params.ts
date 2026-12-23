import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// A sanity bound on untrusted input, not a protocol limit: it must stay above the longest list
// any Orca client ships (the desktop browser bridge's attach stream), or that host sees no claims.
export const MAX_RUNTIME_CLIENT_CAPABILITIES = 256
export const MAX_RUNTIME_CLIENT_CAPABILITY_LENGTH = 128

export const ClientCapabilitiesUpdate = lazyZodSchema(() =>
  z
    .object({
      clientCapabilities: z
        .array(z.string().min(1).max(MAX_RUNTIME_CLIENT_CAPABILITY_LENGTH))
        .max(MAX_RUNTIME_CLIENT_CAPABILITIES)
    })
    .strict()
)

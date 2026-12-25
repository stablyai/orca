import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// Why trimmed: the stores trim before saving, so a blank paste must fail here, not as "required".
// Why bounded: a pasted value larger than any real key or Cookie header is a mistake, not a credential.
export const UsageCredentialApiKeyParams = lazyZodSchema(() =>
  z.strictObject({
    apiKey: z.string().trim().min(1).max(4_096)
  })
)

export const UsageCredentialSessionCookieParams = lazyZodSchema(() =>
  z.strictObject({
    cookie: z.string().trim().min(1).max(65_536)
  })
)

export const ZcodePlanSaveParams = lazyZodSchema(() =>
  z.strictObject({
    id: z.string().min(1).max(128).optional(),
    label: z.string().max(200).optional(),
    site: z.enum(['zai', 'bigmodel']).optional(),
    apiKey: z.string().trim().min(1).max(4_096).optional()
  })
)

export const ZcodePlanRemoveParams = lazyZodSchema(() =>
  z.strictObject({
    id: z.string().min(1).max(128)
  })
)

export const ZcodePlanSelectParams = lazyZodSchema(() =>
  z.strictObject({
    id: z.string().min(1).max(128)
  })
)

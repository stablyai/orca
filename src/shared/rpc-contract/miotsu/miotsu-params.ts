import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalBoolean, OptionalString, requiredString } from '../rpc-param-primitives'

export const MiotsuConnect = lazyZodSchema(() =>
  z.object({
    baseUrl: requiredString('Miotsu URL is required'),
    token: requiredString('Miotsu token is required'),
    account: OptionalString,
    expiresAt: OptionalString,
    allowLoopbackHttp: OptionalBoolean,
    confirmApiOrigin: OptionalBoolean,
    confirmAuthentication: OptionalBoolean
  })
)

export const MiotsuStatus = lazyZodSchema(() =>
  z
    .object({
      account: OptionalString
    })
    .optional()
)

export const MiotsuSelection = lazyZodSchema(() =>
  z
    .object({
      installationId: OptionalString,
      apiOrigin: OptionalString,
      account: OptionalString
    })
    .optional()
)

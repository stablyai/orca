import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { AccountTiersSchema, TierProviderSchema } from '../../settings/provider-account-tiers'

export const AccountTiersReadParams = lazyZodSchema(() =>
  z.strictObject({ provider: TierProviderSchema.optional() }).default({})
)

export const AccountTiersSetParams = lazyZodSchema(() =>
  AccountTiersSchema.extend({ provider: TierProviderSchema })
)

export const AccountTiersReserveParams = lazyZodSchema(() =>
  z.strictObject({ provider: TierProviderSchema, allow: z.boolean() })
)

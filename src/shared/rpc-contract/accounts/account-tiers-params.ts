import * as z from 'zod'
import { AccountTiersSchema, TierProviderSchema } from '../../settings/provider-account-tiers'

export const AccountTiersReadParams = z
  .strictObject({ provider: TierProviderSchema.optional() })
  .default({})

export const AccountTiersSetParams = AccountTiersSchema.extend({ provider: TierProviderSchema })

export const AccountTiersReserveParams = z.strictObject({
  provider: TierProviderSchema,
  allow: z.boolean()
})

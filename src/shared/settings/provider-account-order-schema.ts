import * as z from 'zod'
import type { OrderedAccountProvider } from '../agent-accounts/provider-account-order'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { ProviderAccountTiersSchema, ReserveAllowedSchema } from './provider-account-tiers'

export const ProviderAccountOrderSchema = lazyZodSchema(() =>
  z.object({
    claude: z.array(z.string()).optional(),
    codex: z.array(z.string()).optional()
  } satisfies Record<OrderedAccountProvider, z.ZodType>)
)

export const ProviderAccountOrderUpdateSchema = lazyZodSchema(() =>
  ProviderAccountOrderSchema.strict()
)

export const PROVIDER_ACCOUNT_ORDERING_SHAPE = {
  providerAccountOrder: ProviderAccountOrderSchema,
  providerAccountTiers: ProviderAccountTiersSchema,
  reserveAllowed: ReserveAllowedSchema
}

export const PROVIDER_ACCOUNT_ORDERING_DEFAULTS = {
  providerAccountOrder: {},
  providerAccountTiers: {},
  reserveAllowed: {}
}

import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  ORDERED_ACCOUNT_PROVIDERS,
  type OrderedAccountProvider,
  type ProviderAccountOrder
} from '../agent-accounts/provider-account-order'

export type ProviderAccountTier = { id: string; name: string; reserve: boolean }
export type AccountTiers = {
  tiers: ProviderAccountTier[]
  accountTier: Record<string, string>
}
export type ProviderAccountTiers = Partial<Record<OrderedAccountProvider, AccountTiers>>
export type ReserveAllowed = Partial<Record<OrderedAccountProvider, boolean>>
export type AccountOrderingSettings = {
  providerAccountOrder?: ProviderAccountOrder
  providerAccountTiers?: ProviderAccountTiers
  reserveAllowed?: ReserveAllowed
}

export const AccountTierSchema = lazyZodSchema(() =>
  z.strictObject({
    id: z.string().trim().min(1),
    name: z.string().trim().min(1),
    reserve: z.boolean()
  })
)
export const AccountTiersSchema = lazyZodSchema(() =>
  z.strictObject({
    tiers: z.array(AccountTierSchema),
    accountTier: z.record(z.string().min(1), z.string().min(1))
  })
)
const TierProviderSchema = lazyZodSchema(() => z.enum(ORDERED_ACCOUNT_PROVIDERS))
export const ProviderAccountTiersSchema = lazyZodSchema(() =>
  z.partialRecord(TierProviderSchema, AccountTiersSchema)
)
export const ReserveAllowedSchema = lazyZodSchema(() =>
  z.partialRecord(TierProviderSchema, z.boolean())
)

function normalizeAccountTiers(raw: unknown): AccountTiers | undefined {
  if (!raw || typeof raw !== 'object' || !('tiers' in raw) || !Array.isArray(raw.tiers)) {
    return undefined
  }
  const seen = new Set<string>()
  const tiers = raw.tiers.flatMap((item: unknown) => {
    const parsed = AccountTierSchema.safeParse(item)
    if (!parsed.success || seen.has(parsed.data.id)) {
      return []
    }
    seen.add(parsed.data.id)
    return [parsed.data]
  })
  if (!tiers.length) {
    return undefined
  }
  const assignments = 'accountTier' in raw && raw.accountTier
  const accountTier = Object.fromEntries(
    assignments && typeof assignments === 'object'
      ? Object.entries(assignments)
          .filter(([id, tier]) => id.trim() && typeof tier === 'string' && seen.has(tier.trim()))
          .map(([id, tier]) => [id, tier.trim()])
      : []
  )
  return { tiers, accountTier }
}

export function normalizeProviderAccountTiers(raw: unknown): ProviderAccountTiers {
  if (!raw || typeof raw !== 'object') {
    return {}
  }
  const result: ProviderAccountTiers = {}
  for (const [key, value] of Object.entries(raw)) {
    const provider = TierProviderSchema.safeParse(key)
    const tiers = normalizeAccountTiers(value)
    if (provider.success && tiers) {
      result[provider.data] = tiers
    }
  }
  return result
}

export function normalizeReserveAllowed(raw: unknown): ReserveAllowed {
  if (!raw || typeof raw !== 'object') {
    return {}
  }
  const result: ReserveAllowed = {}
  for (const [key, value] of Object.entries(raw)) {
    const provider = TierProviderSchema.safeParse(key)
    if (provider.success && value === true) {
      result[provider.data] = true
    }
  }
  return result
}

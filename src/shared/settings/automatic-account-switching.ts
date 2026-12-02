import * as z from 'zod'
import type { OrderedAccountProvider } from '../agent-accounts/provider-account-order'
import type { AccountOrderAdvance } from '../agent-accounts/next-account-in-order'
import type { ProviderRateLimits } from '../agent-usage/rate-limits/rate-limit-types'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const AutomaticAccountSwitchingSchema = lazyZodSchema(() => {
  const acceptance = z.strictObject({ acceptedAt: z.number().int().positive() }).nullish()
  return z.strictObject({ claude: acceptance, codex: acceptance })
})

export type AutomaticAccountSwitching = z.output<typeof AutomaticAccountSwitchingSchema>
export type AutomaticAccountAdvance = AccountOrderAdvance & { exhaustedAt: number }

export type AutomaticAccountSwitchHistory = Partial<
  Record<OrderedAccountProvider, { through: number; advances: AutomaticAccountAdvance[] }>
>

export type AutomaticAccountSwitchSettings = {
  automaticAccountSwitching?: AutomaticAccountSwitching
  automaticAccountSwitchHistory?: AutomaticAccountSwitchHistory
}

export function hasIncludedUsageReading(reading: ProviderRateLimits | null): boolean {
  return (
    reading?.status === 'ok' &&
    !reading.extraUsage?.enabled &&
    Boolean(reading.session || reading.weekly || reading.monthly)
  )
}

export function automaticAccountSwitchAcceptedAt(
  settings: AutomaticAccountSwitching | undefined,
  provider: OrderedAccountProvider
): number | undefined {
  const timestamp = settings?.[provider]?.acceptedAt
  return typeof timestamp === 'number' && Number.isSafeInteger(timestamp) && timestamp > 0
    ? timestamp
    : undefined
}

export function automaticAccountSwitchAfter(
  settings: AutomaticAccountSwitchSettings,
  provider: OrderedAccountProvider
): number {
  return automaticAccountSwitchAcceptedAt(settings.automaticAccountSwitching, provider) ===
    undefined
    ? Infinity
    : (settings.automaticAccountSwitchHistory?.[provider]?.through ?? 0)
}

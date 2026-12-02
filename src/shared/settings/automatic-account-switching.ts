import * as z from 'zod'
import type { OrderedAccountProvider } from '../agent-accounts/provider-account-order'
import type { AccountOrderAdvance } from '../agent-accounts/next-account-in-order'

const acceptance = z.strictObject({ acceptedAt: z.number().int().positive() }).nullable()

export const AutomaticAccountSwitchingSchema = z.strictObject({
  claude: acceptance.optional(),
  codex: acceptance.optional()
})

export type AutomaticAccountSwitching = z.output<typeof AutomaticAccountSwitchingSchema>

export type AutomaticAccountSwitchHistory = Partial<
  Record<OrderedAccountProvider, { through: number; advances: AccountOrderAdvance[] }>
>

export type AutomaticAccountSwitchSettings = {
  automaticAccountSwitching?: AutomaticAccountSwitching
  automaticAccountSwitchHistory?: AutomaticAccountSwitchHistory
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
  const acceptedAt = automaticAccountSwitchAcceptedAt(settings.automaticAccountSwitching, provider)
  const through = settings.automaticAccountSwitchHistory?.[provider]?.through
  return acceptedAt === undefined
    ? Number.POSITIVE_INFINITY
    : Math.max(acceptedAt - 1, Number.isFinite(through) ? (through ?? 0) : 0)
}

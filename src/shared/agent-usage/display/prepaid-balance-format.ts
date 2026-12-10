import type {
  PrepaidAccountBalance,
  PrepaidBalanceEntry,
  ProviderRateLimits
} from '../rate-limits/rate-limit-types'
import { formatCurrencyAmount } from './currency-format'

/** Formats a single prepaid balance entry's total using localized currency formatting. */
export function formatPrepaidBalanceEntry(entry: PrepaidBalanceEntry): string {
  return formatCurrencyAmount(entry.total, entry.currencyCode)
}

/** Formats all prepaid currencies for compact chips (e.g. "$4.20" or "¥12.50 · $4.20"). */
export function formatPrepaidBalanceSummary(balance: PrepaidAccountBalance): string {
  if (balance.entries.length === 0) {
    return '—'
  }
  return balance.entries.map(formatPrepaidBalanceEntry).join(' · ')
}

/** Formats a provider's standalone balance summary: prepaid balance, or OpenRouter's key budget remaining when credits are unavailable. */
export function formatProviderBalanceSummary(
  p: Pick<ProviderRateLimits, 'provider' | 'prepaidBalance' | 'extraUsage'>
): string | null {
  if (p.prepaidBalance) {
    return formatPrepaidBalanceSummary(p.prepaidBalance)
  }
  if (
    p.provider === 'openrouter' &&
    p.extraUsage?.unit === 'currency' &&
    p.extraUsage.balance !== null
  ) {
    return formatCurrencyAmount(p.extraUsage.balance, p.extraUsage.currencyCode)
  }
  return null
}

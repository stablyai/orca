import type { PrepaidAccountBalance, PrepaidBalanceEntry } from '../rate-limits/rate-limit-types'
import { formatCurrencyAmount } from './currency-format'

/** Formats a single prepaid balance entry's total using localized currency formatting. */
export function formatPrepaidBalanceEntry(entry: PrepaidBalanceEntry, locale: string): string {
  return formatCurrencyAmount(entry.total, entry.currencyCode, locale)
}

/** Formats all prepaid currencies for compact chips (e.g. "$4.20" or "¥12.50 · $4.20"). */
export function formatPrepaidBalanceSummary(
  balance: PrepaidAccountBalance,
  locale: string
): string {
  if (balance.entries.length === 0) {
    return '—'
  }
  return balance.entries.map((entry) => formatPrepaidBalanceEntry(entry, locale)).join(' · ')
}

import type { PrepaidAccountBalance, PrepaidBalanceEntry } from '../rate-limits/rate-limit-types'
import { formatCurrencyAmount } from './currency-format'

/** Formats a single prepaid balance entry's total using localized currency formatting. */
export function formatPrepaidBalanceEntry(entry: PrepaidBalanceEntry): string {
  return formatCurrencyAmount(entry.total, entry.currencyCode)
}

/** Formats all prepaid currencies for compact chips (e.g. "$4.20" or "¥12.50 · $4.20"). */
export function formatPrepaidBalanceSummary(balance: PrepaidAccountBalance): string {
  if (balance.entries.length === 0) {
    return formatCurrencyAmount(0, 'USD')
  }
  return balance.entries.map(formatPrepaidBalanceEntry).join(' · ')
}

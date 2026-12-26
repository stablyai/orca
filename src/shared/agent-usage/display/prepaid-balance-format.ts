import type { PrepaidAccountBalance, PrepaidBalanceEntry } from '../rate-limits/rate-limit-types'
import { formatCurrencyAmount } from './currency-format'

/** Formats a single prepaid balance entry's total using localized currency formatting. */
export function formatPrepaidBalanceEntry(entry: PrepaidBalanceEntry): string {
  return formatCurrencyAmount(entry.total, entry.currencyCode)
}

/** Formats prepaid currencies for compact chips (e.g. "$4.20" or "¥12.50 · $4.20"). */
export function formatPrepaidBalanceSummary(balance: PrepaidAccountBalance): string {
  if (balance.entries.length === 0) {
    return '—'
  }
  // Why: zero-balance currencies crowd the chip; detail views still list every currency.
  const nonZero = balance.entries.filter((entry) => entry.total !== 0)
  const shown = nonZero.length > 0 ? nonZero : balance.entries.slice(0, 1)
  return shown.map(formatPrepaidBalanceEntry).join(' · ')
}

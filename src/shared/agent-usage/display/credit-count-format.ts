const CREDIT_COUNT_FORMATTER = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 })

/** Whole non-negative credit count displayed in UI and used to pick CLDR plural forms. */
export function roundCreditCount(count: number): number {
  return Number.isFinite(count) ? Math.round(Math.max(0, count)) : 0
}

export function formatCreditCount(count: number): string {
  return CREDIT_COUNT_FORMATTER.format(roundCreditCount(count))
}

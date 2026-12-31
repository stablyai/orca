/** Whole non-negative credit count displayed in UI and used to pick CLDR plural forms. */
export function roundCreditCount(count: number): number {
  return Number.isFinite(count) ? Math.round(Math.max(0, count)) : 0
}

export function formatCreditCount(count: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(roundCreditCount(count))
}

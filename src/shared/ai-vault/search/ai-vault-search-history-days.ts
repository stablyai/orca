export const AI_VAULT_SEARCH_HISTORY_DAYS_MAX = 3_650

export function normalizeAiVaultSearchHistoryDays(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null
  }
  // Normalize fractional days consistently: floor-to-zero cannot mean all history on one side and now on another.
  const days = Math.floor(value)
  return days <= 0 ? null : Math.min(AI_VAULT_SEARCH_HISTORY_DAYS_MAX, days)
}

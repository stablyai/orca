export type NativeChatJournalRetentionSettings = {
  /** Days a chat stays idle before its journal clears replayable-heavy columns; 0 never clears. */
  nativeChatJournalRetentionDays?: number
}

export const NATIVE_CHAT_JOURNAL_RETENTION_NEVER = 0
export const DEFAULT_NATIVE_CHAT_JOURNAL_RETENTION_DAYS = 30
export const NATIVE_CHAT_JOURNAL_RETENTION_DAY_CHOICES: readonly number[] = [
  7,
  30,
  90,
  365,
  NATIVE_CHAT_JOURNAL_RETENTION_NEVER
]

/** Saved days as given, or the default when absent or unusable; persisted settings are untrusted. */
export function nativeChatJournalRetentionDays(
  settings: { readonly nativeChatJournalRetentionDays?: unknown } | null | undefined
): number {
  const days = settings?.nativeChatJournalRetentionDays
  return typeof days === 'number' && Number.isFinite(days) && days >= 0
    ? days
    : DEFAULT_NATIVE_CHAT_JOURNAL_RETENTION_DAYS
}

/** Idle window before a chat's journal fat columns clear; null keeps them forever. */
export function nativeChatJournalRetentionMs(
  settings: { readonly nativeChatJournalRetentionDays?: unknown } | null | undefined
): number | null {
  const days = nativeChatJournalRetentionDays(settings)
  return days === NATIVE_CHAT_JOURNAL_RETENTION_NEVER ? null : days * 24 * 60 * 60_000
}

/**
 * Epoch-ms cutoff before which a chat is idle: no journal activity at or after this time.
 * Callers must pass an ABSOLUTE cutoff — `journalChatBusy` compares it against activity
 * timestamps — so a retention window is turned into `now - window` here, once.
 */
export function nativeChatJournalRetentionIdleBefore(
  settings: { readonly nativeChatJournalRetentionDays?: unknown } | null | undefined,
  now: number = Date.now()
): number | null {
  const windowMs = nativeChatJournalRetentionMs(settings)
  return windowMs === null ? null : now - windowMs
}

import { describe, expect, it } from 'vitest'

import {
  DEFAULT_NATIVE_CHAT_JOURNAL_RETENTION_DAYS,
  NATIVE_CHAT_JOURNAL_RETENTION_NEVER,
  nativeChatJournalRetentionIdleBefore,
  nativeChatJournalRetentionMs
} from './native-chat-journal-retention'

const DAY_MS = 24 * 60 * 60_000

describe('nativeChatJournalRetentionIdleBefore', () => {
  const now = 1_797_000_000_000

  it('returns an absolute epoch cutoff, not the retention window', () => {
    const cutoff = nativeChatJournalRetentionIdleBefore({ nativeChatJournalRetentionDays: 30 }, now)
    expect(cutoff).toBe(now - 30 * DAY_MS)
    // journalChatBusy compares activity timestamps against the cutoff; a window
    // (~2.6e9) fed where an epoch (~1.79e12) belongs marks every chat busy forever.
    expect(cutoff).toBeGreaterThan(1e12)
  })

  it('keeps chats idle past the window and busy before it', () => {
    const cutoff = nativeChatJournalRetentionIdleBefore({ nativeChatJournalRetentionDays: 30 }, now)
    expect(cutoff).not.toBeNull()
    const activityIdle31d = now - 31 * DAY_MS
    const activityToday = now
    // The journalChatBusy comparison: Number(activity) > idleBefore.
    expect(activityIdle31d > (cutoff as number)).toBe(false)
    expect(activityToday > (cutoff as number)).toBe(true)
  })

  it('never clears when retention is 0', () => {
    expect(
      nativeChatJournalRetentionIdleBefore({ nativeChatJournalRetentionDays: NATIVE_CHAT_JOURNAL_RETENTION_NEVER }, now)
    ).toBeNull()
  })

  it('falls back to the default window when settings are absent or unusable', () => {
    expect(nativeChatJournalRetentionIdleBefore(undefined, now)).toBe(
      now - DEFAULT_NATIVE_CHAT_JOURNAL_RETENTION_DAYS * DAY_MS
    )
    expect(
      nativeChatJournalRetentionIdleBefore({ nativeChatJournalRetentionDays: 'nope' }, now)
    ).toBe(now - DEFAULT_NATIVE_CHAT_JOURNAL_RETENTION_DAYS * DAY_MS)
  })

  it('exposes the raw window for callers that need a duration', () => {
    expect(nativeChatJournalRetentionMs({ nativeChatJournalRetentionDays: 7 })).toBe(7 * DAY_MS)
    expect(nativeChatJournalRetentionMs({ nativeChatJournalRetentionDays: 0 })).toBeNull()
  })
})

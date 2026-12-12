export const INBOX_HISTORY_PAGE_DEFAULT_SIZE = 100
export const INBOX_HISTORY_PAGE_MAX_SIZE = 1_000
export const INBOX_HISTORY_PAGE_MAX_BYTES = 1024 * 1024

export type InboxHistoryPageInfo = {
  version: 1
  throughSequence: number
  nextCursor: string | null
  hasMore: boolean
  consistency: 'bounded-live-read'
}

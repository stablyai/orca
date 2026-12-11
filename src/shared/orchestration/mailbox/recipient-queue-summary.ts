/** Non-blocking queue depth and busy-state summary returned on orchestration.send receipts. */
export type RecipientQueueSummary = {
  unreadCount: number
  highUnreadCount: number
  oldestUnreadAgeSec: number | null
  turnRunning?: boolean
}

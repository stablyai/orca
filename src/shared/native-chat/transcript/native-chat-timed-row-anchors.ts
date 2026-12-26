export type TimedRowMessages = {
  readonly length: number
  at(index: number): { id: string; timestamp: number | null } | undefined
}

function firstDatedId(messages: TimedRowMessages): string | null {
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages.at(i)
    if (message && message.timestamp !== null) {
      return message.id
    }
  }
  return null
}

/** Rows that are not part of the conversation but happened during it, such as a worker's approval:
 *  the message each follows is the last dated one at or before its time; null when no message is
 *  dated. A row older than every loaded message waits for the history it belongs to; with
 *  `noOlder` there is none, so it follows the first. */
export function anchorNativeChatTimedRows(
  messages: TimedRowMessages,
  rows: readonly { key: string; at: number; noOlder?: boolean }[]
): [key: string, messageId: string | null][] {
  const ordered = rows.toSorted((a, b) => a.at - b.at)
  // Invalid dates interrupt the display sort. Look up the other dates in time order anyway.
  const lookup = ordered.some((row) => Number.isNaN(row.at))
    ? ordered.map((_, i) => i).toSorted((a, b) => (ordered[a]!.at || 0) - (ordered[b]!.at || 0))
    : undefined
  const anchors: [string, string | null][] = []
  let cursor = messages.length - 1
  let hasDates = false
  // Earlier prompts can only move the anchor left, even when the messages are out of time order.
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    const index = lookup?.[i] ?? i
    const row = ordered[index]!
    while (cursor >= 0) {
      const message = messages.at(cursor)
      if (message && message.timestamp !== null) {
        hasDates = true
        if (Number.isNaN(row.at)) {
          break
        }
        if (message.timestamp <= row.at) {
          anchors[index] = [row.key, message.id]
          break
        }
      }
      cursor -= 1
    }
    if (!hasDates) {
      return ordered.map(({ key }) => [key, null])
    }
  }
  for (const [index, row] of ordered.entries()) {
    if (row.noOlder && !anchors[index]) {
      anchors[index] = [row.key, firstDatedId(messages)]
    }
  }
  return anchors.filter(Boolean)
}

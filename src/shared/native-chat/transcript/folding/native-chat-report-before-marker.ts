import { nativeChatReportBeforeMarker } from '../turns/native-chat-quiet-turns'
import type { NativeChatTurnFoldRow } from './native-chat-turn-fold'

/** The report an agent gave before closing with a nothing-to-report marker; it stays visible with that marker. */
export function reportBeforeMarker(
  rows: readonly NativeChatTurnFoldRow[],
  beforeMarker: ReadonlyMap<number, number>,
  index: number
): number | undefined {
  const marker = rows[index]
  if (!marker?.quietMarker || !marker.reply) {
    return undefined
  }
  const newestFirst = [marker.reply]
  for (let prior = beforeMarker.get(index); prior !== undefined; prior = beforeMarker.get(prior)) {
    const row = rows[prior]
    if (!row?.reply) {
      break
    }
    newestFirst.push(row.reply)
    if (!row.quietMarker) {
      return row.replyEnd === 'work' && nativeChatReportBeforeMarker(newestFirst) === 'teardown'
        ? prior
        : undefined
    }
  }
  return undefined
}

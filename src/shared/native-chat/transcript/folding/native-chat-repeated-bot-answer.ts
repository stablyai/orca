import type { NativeChatBlock } from '../../native-chat-types'
import type { NativeChatTurnFoldRow } from './native-chat-turn-fold'

/** The words of a reply that is one plain text and nothing else. */
export function plainReplyText(blocks: readonly NativeChatBlock[]): string | undefined {
  const block = blocks.length === 1 ? blocks[0] : undefined
  return block?.type === 'text' && !block.presentation && !block.tone && !block.providerFrame
    ? block.text
    : undefined
}

function plainBotReply(row: NativeChatTurnFoldRow): string | undefined {
  const message = row.botReply
  return !message ||
    message.shortened ||
    message.drawnMarkdown !== undefined ||
    row.asks ||
    row.quietMarker ||
    row.goalCheckAnswer ||
    row.reportsFailure
    ? undefined
    : plainReplyText(message.blocks)
}

/** A wakeup can repeat an answer word for word: the last copy stays visible, this one goes to the disclosure. */
export function repeatedAfterBoundary(
  rows: readonly NativeChatTurnFoldRow[],
  index: number,
  answers: ReadonlySet<number>
): boolean {
  const first = rows[index]!
  const text = plainBotReply(first)
  if (text === undefined) {
    return false
  }
  let crossed = false
  for (let at = index + 1; at < rows.length; at += 1) {
    const row = rows[at]!
    if (row.turnKey !== first.turnKey) {
      return false
    }
    crossed ||= row.replyBoundary === true
    if (row.draws && row.role !== 'reasoning' && !row.narration) {
      return (
        crossed &&
        answers.has(at) &&
        first.botReply?.from === row.botReply?.from &&
        first.botReply?.model === row.botReply?.model &&
        first.botReply?.provider === row.botReply?.provider &&
        text === plainBotReply(row)
      )
    }
  }
  return false
}

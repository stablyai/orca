import type { NativeChatTurnFoldRow } from './native-chat-turn-fold'

function plainBotReply(row: NativeChatTurnFoldRow): string | undefined {
  const message = row.botReply
  if (
    !message ||
    message.shortened ||
    message.drawnMarkdown !== undefined ||
    message.blocks.length !== 1 ||
    row.asks ||
    row.quietMarker ||
    row.goalCheckAnswer ||
    row.reportsFailure
  ) {
    return undefined
  }
  const block = message.blocks[0]
  return block?.type === 'text' && !block.presentation && !block.tone && !block.providerFrame
    ? block.text
    : undefined
}

// A wakeup can repeat an answer verbatim. Keep the last copy visible and the first in the disclosure.
export function repeatedAfterBoundary(
  rows: readonly NativeChatTurnFoldRow[],
  index: number,
  answers: ReadonlySet<number>
): boolean {
  const boundary = rows[index + 1]
  if (!boundary?.replyBoundary || !answers.has(index + 2)) {
    return false
  }
  const first = rows[index]!
  const next = rows[index + 2]
  if (
    !next ||
    first.turnKey !== boundary.turnKey ||
    first.turnKey !== next.turnKey ||
    first.botReply?.from !== next.botReply?.from ||
    first.botReply?.model !== next.botReply?.model ||
    first.botReply?.provider !== next.botReply?.provider
  ) {
    return false
  }
  const text = plainBotReply(first)
  return text !== undefined && text === plainBotReply(next)
}

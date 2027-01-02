import type { NativeChatTurnFoldRow } from './native-chat-turn-fold'

/** The agent asked for a question card's answer, so it steers nothing and the work around it folds. */
export function withoutCardAnswerSteers(
  rows: readonly NativeChatTurnFoldRow[]
): readonly NativeChatTurnFoldRow[] {
  const quotes = new Map<string | undefined, string[]>()
  return rows.map((row) => {
    const { turnKey, replyQuotes, userText } = row
    if (replyQuotes?.length) {
      quotes.set(turnKey, [...(quotes.get(turnKey) ?? []), ...replyQuotes])
    }
    return userText && quotes.get(turnKey)?.some((quote) => userText.startsWith(quote))
      ? { ...row, endsAnswer: false, steersTurn: false }
      : row
  })
}

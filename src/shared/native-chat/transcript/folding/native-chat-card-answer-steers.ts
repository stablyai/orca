import type { NativeChatTurnFoldRow } from './native-chat-turn-fold'

/** An option picked on a question card was asked for, so the next words are work; words before it may be a report and stay. */
export function withoutCardAnswerSteers(
  rows: readonly NativeChatTurnFoldRow[]
): readonly NativeChatTurnFoldRow[] {
  const repliesByTurn = new Map<string | undefined, string[]>()
  return rows.map((row) => {
    const { turnKey, optionReplies, userText } = row
    const replies = repliesByTurn.get(turnKey)
    if (replies) {
      replies.push(...(optionReplies ?? []))
    } else if (optionReplies?.length) {
      repliesByTurn.set(turnKey, [...optionReplies])
    }
    return userText && replies && picksOnlyOptions(userText, replies)
      ? { ...row, steersTurn: false }
      : row
  })
}

/** Words of the person's own beside or instead of a pick still steer. */
function picksOnlyOptions(userText: string, replies: readonly string[]): boolean {
  const unread = replies.reduce(
    (rest, reply) => (rest.startsWith(reply) ? rest.slice(reply.length) : rest),
    `${userText}\n\n`
  )
  return unread === ''
}

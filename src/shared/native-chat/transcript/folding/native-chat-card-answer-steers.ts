import type { NativeChatTurnFoldRow } from './native-chat-turn-fold'

/** The agent asked for an option picked on its question card, so it steers nothing and the work around it folds. */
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
      ? { ...row, endsAnswer: false, steersTurn: false }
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

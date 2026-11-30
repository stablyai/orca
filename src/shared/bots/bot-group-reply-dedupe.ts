import type { BotGroupTurn } from './bot-group-schema'

/** A finished turn's exact reply, and the provider turn item that completed it. */
export type PublishedGroupReply = {
  operationId: string
  itemId: string
}

type PublishedReplyTurn = Pick<BotGroupTurn, 'operationId' | 'reply' | 'replyItemId'>

/**
 * Whether this completion was already published under another operation. One provider turn can end
 * once per queued delivery; the same completion must not quote the coordinator's answer twice.
 */
export function groupReplyAlreadyPublished(
  messages: readonly { turns: readonly PublishedReplyTurn[] }[],
  reply: PublishedGroupReply
): boolean {
  return messages.some((message) =>
    message.turns.some(
      (turn) =>
        turn.operationId !== reply.operationId &&
        turn.replyItemId === reply.itemId &&
        turn.reply !== null
    )
  )
}

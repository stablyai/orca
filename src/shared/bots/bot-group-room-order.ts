import { groupedBy } from '../collections/grouped-by'
import {
  botGroupTurnReplyText,
  type BotGroupMessage,
  type BotGroupPostedReply
} from './bot-group-schema'
import { botGroupTurnHasSavedEnd } from './bot-group-turn-end'

type Line = Pick<BotGroupMessage, 'id' | 'sequence' | 'rootRequestId' | 'rootSequence'>

/** A room page in reading order: every line that continues a person's post (peer mail, @Name
 *  hand-offs, the paused line) follows that post, in stored order. Lines whose post is on an
 *  earlier page lead the page, one post's lines together, oldest post first. */
export function botGroupRoomOrder<T extends Line>(messages: readonly T[]): T[] {
  return orderRoomMessages(messages, (line) => line.rootRequestId)
}

function orderRoomMessages<T extends Line>(
  messages: readonly T[],
  parent: (line: T) => string | undefined
): T[] {
  const rootOf = (line: T) => {
    const id = parent(line)
    return id !== undefined && id !== line.id ? id : null
  }
  const loaded = new Set(messages.map((line) => line.id))
  const continuing = groupedBy(
    messages.filter((line) => rootOf(line) !== null),
    (line) => rootOf(line) ?? ''
  )
  const earlier = [...continuing]
    .filter(([root]) => !loaded.has(root))
    .sort(
      ([, left], [, right]) =>
        (left[0]?.rootSequence ?? left[0]?.sequence ?? 0) -
        (right[0]?.rootSequence ?? right[0]?.sequence ?? 0)
    )
    .flatMap(([, lines]) => lines)
  return [
    ...earlier,
    ...messages.flatMap((line) =>
      rootOf(line) === null ? [line, ...(continuing.get(line.id) ?? [])] : []
    )
  ]
}

export type BotGroupRoomRow = BotGroupMessage & { detached?: true }

export function botGroupRoomTimeline(
  messages: readonly BotGroupMessage[],
  replies: readonly BotGroupPostedReply[] = []
): BotGroupRoomRow[] {
  const requestingOperationId = (message: BotGroupMessage) =>
    message.id.startsWith('handoff:') ? message.id.slice(8, message.id.lastIndexOf(':')) : ''
  const completedHandoffs = new Set<string>()
  const handoffByOperation = new Map<string, string>()
  for (const message of messages) {
    if (!message.id.startsWith('handoff:')) {
      continue
    }
    for (const turn of message.turns) {
      if (
        !turn.revoked &&
        botGroupTurnHasSavedEnd(turn) &&
        botGroupTurnReplyText(turn.reply, turn.answer)?.trim()
      ) {
        completedHandoffs.add(message.id)
        handoffByOperation.set(turn.operationId, message.id)
      }
    }
  }
  // A finished hand-off stays in sequence. Its pending children must follow it, even across pages.
  const ordered = orderRoomMessages(messages, (message) =>
    completedHandoffs.has(message.id)
      ? undefined
      : (handoffByOperation.get(requestingOperationId(message)) ?? message.rootRequestId)
  )
  if (!replies.length) {
    return ordered
  }
  const posted = new Map(replies.map((reply) => [reply.turn.operationId, reply]))
  const loaded = new Set(messages.map(({ sequence }) => sequence))
  for (const message of messages) {
    for (const turn of message.turns) {
      const reply = posted.get(turn.operationId)
      if (reply) {
        posted.set(turn.operationId, { ...reply, turn: { ...turn, reply: reply.turn.reply } })
      }
    }
  }
  const placed = [...posted.values()]
    .filter(({ order }) => loaded.has(order.after))
    .sort(
      (a, b) =>
        a.order.after - b.order.after ||
        a.order.reply - b.order.reply ||
        (a.order.tie ?? 0) - (b.order.tie ?? 0)
    )
  const detached = new Set(placed.map(({ turn }) => turn.operationId))
  const followsReply = (message: BotGroupMessage) =>
    !completedHandoffs.has(message.id) && detached.has(requestingOperationId(message))
  const handoffs = groupedBy(ordered.filter(followsReply), requestingOperationId)
  const visible = ordered.filter((message) => !followsReply(message))
  const positions = new Map(visible.map(({ sequence }, index) => [sequence, index]))
  let position = 0
  for (const { sequence } of messages) {
    position = Math.max(position, positions.get(sequence) ?? 0)
    positions.set(sequence, position)
  }
  const repliesAtPosition = groupedBy(placed, ({ order }) => positions.get(order.after))
  return visible.flatMap((message, index) => {
    const turns = message.turns.filter((turn) => !detached.has(turn.operationId))
    const followUps: BotGroupRoomRow[] = (repliesAtPosition.get(index) ?? []).flatMap(
      ({ order, turn }) => [
        {
          id: `reply:${turn.operationId}`,
          groupId: message.groupId,
          threadId: message.threadId,
          sequence: order.after,
          createdAt: message.createdAt,
          text: '',
          author: { kind: 'bot', id: turn.botId, name: turn.botName },
          turns: [turn],
          detached: true
        },
        ...(handoffs.get(turn.operationId) ?? [])
      ]
    )
    return [turns.length === message.turns.length ? message : { ...message, turns }, ...followUps]
  })
}

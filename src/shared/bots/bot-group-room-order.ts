import { groupedBy } from '../collections/grouped-by'
import type { BotGroupMessage, BotGroupPostedReply } from './bot-group-schema'

type Line = Pick<BotGroupMessage, 'id' | 'sequence' | 'rootRequestId' | 'rootSequence'>

/** A room page in reading order: every line that continues a person's post (peer mail, @Name
 *  hand-offs, the paused line) follows that post, in stored order. Lines whose post is on an
 *  earlier page lead the page, one post's lines together, oldest post first. */
export function botGroupRoomOrder<T extends Line>(messages: readonly T[]): T[] {
  const rootOf = (line: T) =>
    line.rootRequestId !== undefined && line.rootRequestId !== line.id ? line.rootRequestId : null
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

function parentsOf(message: BotGroupMessage, posted: ReadonlyMap<string, number>): string[] {
  if (message.parentOperationIds) {
    return message.parentOperationIds
  }
  // Hand-offs older builds saved name their turn only in the id, and follow just its own reply.
  const operationId = message.id.startsWith('handoff:')
    ? message.id.slice(8, message.id.lastIndexOf(':'))
    : ''
  return posted.has(operationId) ? [operationId] : []
}

export function botGroupRoomTimeline(
  messages: readonly BotGroupMessage[],
  replies: readonly BotGroupPostedReply[] = []
): BotGroupRoomRow[] {
  const ordered = botGroupRoomOrder(messages)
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
  const detached = new Map(placed.map(({ turn }, index) => [turn.operationId, index]))
  const rankOf = (operationId: string) => detached.get(operationId) ?? -1
  // The posted reply each turn came from, through any turns between. Parents are stored first.
  const sourceReply = new Map(placed.map(({ turn }) => [turn.operationId, turn.operationId]))
  const replyBefore = new Map<string, string>()
  for (const message of messages) {
    const reply = parentsOf(message, detached)
      .flatMap((parent) => sourceReply.get(parent) ?? [])
      .reduce<string | undefined>(
        (latest, next) => (latest && rankOf(latest) > rankOf(next) ? latest : next),
        undefined
      )
    if (!reply) {
      continue
    }
    replyBefore.set(message.id, reply)
    for (const { operationId } of message.turns) {
      // An answer that ended before the reply that asked stays on its line, which follows that reply.
      if (rankOf(operationId) < rankOf(reply)) {
        detached.delete(operationId)
        sourceReply.set(operationId, reply)
      }
    }
  }
  const followers = groupedBy(ordered, ({ id }) => replyBefore.get(id))
  const visible = followers.get(undefined) ?? []
  const positions = new Map(visible.map(({ sequence }, index) => [sequence, index]))
  // -1: every line up to the reply's place follows a posted reply itself.
  let position = -1
  for (const { sequence } of messages) {
    position = Math.max(position, positions.get(sequence) ?? -1)
    positions.set(sequence, position)
  }
  const repliesAtPosition = groupedBy(
    placed.filter(({ turn }) => detached.has(turn.operationId)),
    ({ order }) => positions.get(order.after)
  )
  const withoutPostedTurns = (message: BotGroupMessage) => {
    const turns = message.turns.filter((turn) => !detached.has(turn.operationId))
    return turns.length === message.turns.length ? message : { ...message, turns }
  }
  const repliesAt = (index: number, message: BotGroupMessage) =>
    (repliesAtPosition.get(index) ?? []).flatMap(({ order, turn }): BotGroupRoomRow[] => [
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
      ...(followers.get(turn.operationId) ?? []).map(withoutPostedTurns)
    ])
  return [
    ...messages.slice(0, 1).flatMap((message) => repliesAt(-1, message)),
    ...visible.flatMap((message, index) => [
      withoutPostedTurns(message),
      ...repliesAt(index, message)
    ])
  ]
}

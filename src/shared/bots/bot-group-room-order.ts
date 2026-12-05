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

function isQuietItemWake(message: BotGroupMessage): boolean {
  return (
    message.fromItems === true &&
    message.author.kind === 'bot' &&
    !message.mentioned &&
    !message.images?.length &&
    !message.remoteAsks?.length &&
    message.turns.length > 0 &&
    message.turns.every(
      (turn) =>
        turn.reply === '' &&
        !turn.revoked &&
        turn.error === undefined &&
        !turn.failure &&
        turn.answer === undefined &&
        !turn.mailed?.length &&
        !turn.handedOff?.length &&
        !turn.workerDispatchIds?.length
    )
  )
}

export function botGroupRoomTimeline(
  messages: readonly BotGroupMessage[],
  replies: readonly BotGroupPostedReply[] = []
): BotGroupRoomRow[] {
  const ordered = botGroupRoomOrder(messages)
  if (!replies.length) {
    return ordered.filter((message) => !isQuietItemWake(message))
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
  const handoffTo = (message: BotGroupMessage) =>
    message.id.startsWith('handoff:') ? message.id.slice(8, message.id.lastIndexOf(':')) : ''
  const handoffs = groupedBy(
    ordered.filter((message) => detached.has(handoffTo(message))),
    handoffTo
  )
  const visible = ordered.filter((message) => !handoffs.has(handoffTo(message)))
  const positions = new Map(visible.map(({ sequence }, index) => [sequence, index]))
  let position = 0
  for (const { sequence } of messages) {
    position = Math.max(position, positions.get(sequence) ?? 0)
    positions.set(sequence, position)
  }
  const repliesAtPosition = groupedBy(placed, ({ order }) => positions.get(order.after))
  return visible.flatMap((message, index) => {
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
    if (isQuietItemWake(message)) {
      return followUps
    }
    const turns = message.turns.filter((turn) => !detached.has(turn.operationId))
    return [turns.length === message.turns.length ? message : { ...message, turns }, ...followUps]
  })
}

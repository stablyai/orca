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

export type BotGroupRoomRow = BotGroupMessage & {
  detached?: true
  /** The post an answer serves, when something else stands between them. */
  question?: { id: string; text: string }
}

/** Each turn on its newest line only: an answer posted below leaves its mark on the post, or a page
 *  loaded before that still holds it there. */
function withoutMovedTurns(messages: readonly BotGroupMessage[]): readonly BotGroupMessage[] {
  const answers = new Map(
    messages.flatMap(({ id, turns }) =>
      id.startsWith('reply:') ? turns.map((turn) => [turn.operationId, id]) : []
    )
  )
  if (!answers.size) {
    return messages
  }
  return messages.flatMap((message) => {
    const turns = message.turns.filter(
      ({ operationId }) => (answers.get(operationId) ?? message.id) === message.id
    )
    if (turns.length === message.turns.length) {
      return [message]
    }
    // The answer names who asked, so a member's line has nothing left to say.
    return turns.length || message.author.kind === 'owner' ? [{ ...message, turns }] : []
  })
}

/** A line a member's own work made, which no other member asked for. */
export const isOwnLine = ({ author, requester, answeredBy }: BotGroupMessage) =>
  author.kind === 'bot' && !requester && !answeredBy

/** A member's own line whose turns ended without a word, which draws nothing. */
const drawsNothing = (message: BotGroupMessage) =>
  isOwnLine(message) &&
  message.turns.length > 0 &&
  message.turns.every(
    ({ reply, outcome, answer }) => reply === null && outcome === 'success' && answer === undefined
  )

/** Names an answer's post where a line of another request stands between the two. */
function withNeededQuestions(rows: readonly BotGroupRoomRow[]): BotGroupRoomRow[] {
  let above: string | undefined
  return rows.map((row) => {
    if (drawsNothing(row)) {
      return row
    }
    const request = row.serves?.id ?? row.rootRequestId ?? row.id
    if (request === row.id || request === above) {
      above = request
      return row
    }
    above = undefined
    const { id, text = '' } = row.serves ?? {}
    // Who answers is named beside it already.
    const mention = `@${row.turns[0]?.botName} `
    const words = text.startsWith(mention) ? text.slice(mention.length) : text
    return id && words ? { ...row, question: { id, text: words } } : row
  })
}

/** A room page as it is read: every line where it was posted, older lines under their post. */
export function botGroupRoomTimeline(
  messages: readonly BotGroupMessage[],
  replies: readonly BotGroupPostedReply[] = []
): BotGroupRoomRow[] {
  return withNeededQuestions(withPostedReplies(withoutMovedTurns(messages), replies))
}

function withPostedReplies(
  messages: readonly BotGroupMessage[],
  replies: readonly BotGroupPostedReply[]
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

import { groupedBy } from '../../collections/grouped-by'
import { markdownPlainText } from '../../markdown/markdown-plain-text'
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

export type BotGroupQuestion = NonNullable<BotGroupMessage['serves']>

export type BotGroupRoomRow = BotGroupMessage & {
  detached?: true
  /** What an answer replies to, when something else stands between them. */
  question?: BotGroupQuestion
}

/** Each turn, and each question to another computer, on its newest line only: an answer posted below
 *  leaves its mark on the post, or a page loaded before that still holds it there. */
function withoutMovedTurns(messages: readonly BotGroupMessage[]): readonly BotGroupMessage[] {
  const answers = new Map(
    messages.flatMap(({ id, turns, remoteAsks = [] }) =>
      id.startsWith('reply:')
        ? [...turns.map((turn) => turn.operationId), ...remoteAsks.map((ask) => ask.requestId)].map(
            (held) => [held, id]
          )
        : []
    )
  )
  if (!answers.size) {
    return messages
  }
  return messages.flatMap((message) => {
    const holds = (answer: string) => (answers.get(answer) ?? message.id) === message.id
    const turns = message.turns.filter(({ operationId }) => holds(operationId))
    const remoteAsks = message.remoteAsks?.filter(({ requestId }) => holds(requestId))
    if (
      turns.length === message.turns.length &&
      remoteAsks?.length === message.remoteAsks?.length
    ) {
      return [message]
    }
    // The answer names who asked, so a member's line has nothing left to say.
    return turns.length || message.author.kind === 'owner' || message.posted
      ? [{ ...message, turns, remoteAsks }]
      : []
  })
}

/** A line a member's own work made, which no other member asked for; a post in its own words is not one. */
export const isOwnLine = ({ author, posted, requester, answeredBy }: BotGroupMessage) =>
  author.kind === 'bot' && !posted && !requester && !answeredBy

/** A question in the words it reads now, which an edit may have changed since it was quoted. */
export const editedQuestion = (question: BotGroupQuestion, edit: string | undefined) =>
  edit === undefined ? question : { ...question, text: markdownPlainText(edit) }

/** The post or reply a question quotes. */
export const questionPostId = ({ id, from }: BotGroupQuestion): string => from?.operationId ?? id

/** A member's own line whose turns ended without a word, which draws nothing. */
const drawsNothing = (message: BotGroupMessage) =>
  isOwnLine(message) &&
  message.turns.length > 0 &&
  message.turns.every(
    ({ reply, outcome, answer }) => reply === null && outcome === 'success' && answer === undefined
  )

/** Whether the phone says over a row who asked or followed up. An answer from another computer names
 *  its member itself. */
export const phoneRowHasPeerLine = (row: BotGroupRoomRow): boolean =>
  !(row.fromItems && row.turns.length === 1) &&
  !(row.question && !row.answeredBy) &&
  !row.remoteAsks?.length

/** Whether a row is this post, or draws this turn or answer from another computer. */
export const botGroupRowHolds = (
  { id, turns, remoteAsks }: BotGroupMessage,
  wanted: string
): boolean =>
  id === wanted ||
  turns.some(({ operationId }) => operationId === wanted) ||
  (remoteAsks?.some(({ requestId }) => requestId === wanted) ?? false)

// A late answer's row stays the same object while its line does.
const withQuestion = new WeakMap<BotGroupMessage, BotGroupRoomRow>()

/** Names what an answer replies to, except right below it and below its other answers there. */
function withNeededQuestions(
  rows: readonly BotGroupRoomRow[],
  hasEarlier: boolean
): BotGroupRoomRow[] {
  let above: BotGroupRoomRow | undefined
  let answered: string | undefined
  return rows.map((row) => {
    if (drawsNothing(row)) {
      return row
    }
    const question = row.serves
    const asked = question?.from?.operationId ?? question?.id ?? row.rootRequestId ?? row.id
    const near = [above?.id, above?.turns.at(-1)?.operationId, answered].includes(asked)
    above = row
    answered = near ? asked : undefined
    const gone = () => !hasEarlier && !rows.some((other) => botGroupRowHolds(other, asked))
    if (!question?.text || near || gone()) {
      return row
    }
    const known = withQuestion.get(row) ?? { ...row, question }
    withQuestion.set(row, known)
    return known
  })
}

/** A room page as it is read: every line where it was posted, older lines under their post. */
export function botGroupRoomTimeline(
  messages: readonly BotGroupMessage[],
  replies: readonly BotGroupPostedReply[] = [],
  hasEarlier = false
): BotGroupRoomRow[] {
  return withNeededQuestions(withPostedReplies(withoutMovedTurns(messages), replies), hasEarlier)
}

function parentsOf(message: BotGroupMessage, posted: ReadonlySet<string>): string[] {
  if (message.parentOperationIds) {
    return message.parentOperationIds
  }
  // Hand-offs older builds saved name their turn only in the id, and follow just its own reply.
  const operationId = message.id.startsWith('handoff:')
    ? message.id.slice(8, message.id.lastIndexOf(':'))
    : ''
  return posted.has(operationId) ? [operationId] : []
}

/** Lines earlier releases saved, whose late answers have a place of their own beside them. */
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
  // The posted replies each turn came from, its own too, through any turns between. Parents are stored first.
  const sources = new Map(placed.map(({ turn }, rank) => [turn.operationId, [rank]]))
  const latestBefore = (ranks: readonly number[], time: number) =>
    ranks.reduce(
      (latest, rank) => (placed[rank].order.reply < time ? Math.max(latest, rank) : latest),
      -1
    )
  const replyBefore = new Map<string, string>()
  for (const message of messages) {
    const ranks = [
      ...new Set(parentsOf(message, detached).flatMap((parent) => sources.get(parent) ?? []))
    ]
    if (!ranks.length) {
      continue
    }
    const end = Math.max(
      ...message.turns.map(
        ({ endedAt, error, revoked }) =>
          endedAt ?? (error !== undefined || revoked ? message.createdAt : Infinity)
      )
    )
    // A turn that had ended when a reply was posted is not news below that reply.
    const latest = latestBefore(ranks, end)
    if (latest >= 0) {
      replyBefore.set(message.id, placed[latest].turn.operationId)
    }
    // What this line starts ends after it, so of the replies before it only the newest can matter.
    const newest = latestBefore(ranks, message.createdAt)
    const passedOn = ranks.filter((rank) => rank >= newest)
    for (const { operationId } of message.turns) {
      sources.set(operationId, [...passedOn, ...(sources.get(operationId) ?? [])])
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
  const repliesAtPosition = groupedBy(placed, ({ order }) => positions.get(order.after))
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

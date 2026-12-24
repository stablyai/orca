import { groupedBy } from '../collections/grouped-by'
import { BOT_GROUP_WOKEN_OPERATION_PREFIX } from './bot-group'
import type { BotGroupMessage, BotGroupPostedReply, BotGroupTurn } from './bot-group-schema'

type Line = Pick<BotGroupMessage, 'id' | 'sequence' | 'rootRequestId' | 'rootSequence'> &
  Partial<Pick<BotGroupMessage, 'author' | 'createdAt'>> & {
    turns?: readonly Pick<BotGroupTurn, 'operationId' | 'continuedBy'>[]
  }

/** Where a head reads: just before (-1), at (0) or after (1) the line stored at `sequence`, then by
 *  `order` among the heads that share that place. */
type Place = readonly [sequence: number, side: -1 | 0 | 1, order: number]

const isWoken = (id: string) => id.startsWith(BOT_GROUP_WOKEN_OPERATION_PREFIX)
const handoffParent = (line: Line) =>
  line.id.startsWith('handoff:') ? line.id.slice(8, line.id.lastIndexOf(':')) : ''
/** The operation of the person's post that steered into a woken line's turn. */
const steerOf = (line: Line) => (isWoken(line.id) ? line.turns?.[0]?.continuedBy : undefined)
/** The second an operation was minted in, which its id starts with; 0 for other ids. One post mints
 *  its members' operations milliseconds apart, so a finer clock would split them into two posts. */
const mintedSecond = (operationId: string) => Number(/^(\d{10})\d{3}-/.exec(operationId)?.[1] ?? 0)

/** The room's own post (author `owner`: a person's or an automation run's) that a woken line reads
 *  before: the first one stored after both the request its turn served and the last post made by the
 *  turn's end. `before` holds the lines stored before it, newest first; only its owner's posts count,
 *  so it may leave the others out. */
export function ownerPostAfterWokenTurn<T extends Line>(
  woken: Line,
  before: Iterable<T>
): T | undefined {
  const { createdAt: ended = Infinity, rootSequence = 0 } = woken
  let next: T | undefined
  for (const line of before) {
    if (line.sequence <= rootSequence) {
      break
    }
    if (line.author?.kind !== 'owner' || (line.rootRequestId ?? line.id) !== line.id) {
      continue
    }
    if ((line.createdAt ?? 0) <= ended) {
      break
    }
    next = line
  }
  return next
}

function* newestFirst<T>(lines: readonly T[]): Generator<T> {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    yield lines[index]!
  }
}

/** A room page in reading order: the whole room's order, kept to the page's lines. Every line reads
 *  with its head, in stored order. Peer mail, @Name hand-offs and the paused line have the post
 *  they continue as head; hand-offs that start from a woken turn have its line, though they keep
 *  its old request as root. A head stands where it was stored, but a woken line stands just before
 *  the person's post that steered into its turn, or the owner's post that came between its turn's end
 *  and the line (`ownerPostAfterWokenTurn`). A head on an earlier page leads the page, as near its
 *  place as the page can tell. */
export function botGroupRoomOrder<T extends Line>(messages: readonly T[]): T[] {
  const byOperation = new Map<string, T>()
  const headOf = new Map<T, string>()
  const places = new Map<string, Place>()
  // The owner's lines so far: a woken line walks back over these alone, not over every line.
  const ownerLines: T[] = []
  // What a line follows is stored before it, so one pass reaches the start of every chain.
  for (const line of messages) {
    const parent = handoffParent(line)
    const parentLine = byOperation.get(parent)
    const woken = [line.id, parent, (parentLine && headOf.get(parentLine)) ?? ''].find(isWoken)
    const head = woken ?? line.rootRequestId ?? line.id
    headOf.set(line, head)
    if (head === line.id) {
      const steer = steerOf(line)
      const next =
        steer === undefined
          ? woken && ownerPostAfterWokenTurn(line, newestFirst(ownerLines))
          : byOperation.get(steer)
      const moved = next && headOf.get(next) === next.id
      places.set(line.id, moved ? [next.sequence, -1, line.sequence] : [line.sequence, 0, 0])
    }
    for (const { operationId } of line.turns ?? []) {
      byOperation.set(operationId, line)
    }
    if (line.author?.kind === 'owner') {
      ownerLines.push(line)
    }
  }
  // A steering post on an earlier page is later than every request known to be older than it: the
  // woken line's own, and that of a line that answers an operation minted before the steer.
  let newest = 0
  messages
    .map((line) => ({ line, steer: steerOf(line) }))
    .map((row) => ({ ...row, second: mintedSecond(row.steer ?? handoffParent(row.line)) }))
    .filter(({ steer, second }) => second > 0 || steer !== undefined)
    .sort((a, b) => a.second - b.second || Number(!a.steer) - Number(!b.steer))
    .forEach(({ line, steer, second }, order) => {
      const request = line.rootSequence ?? 0
      newest = second > 0 ? Math.max(newest, request) : newest
      if (steer !== undefined && !byOperation.has(steer)) {
        places.set(line.id, [second > 0 ? newest : request, 1, order])
      }
    })
  // A woken line on an earlier page was stored just before its first hand-off, so most likely after
  // the other lines there: at the newest sequence that is no known post's.
  const posts = new Set(messages.map((line) => line.rootSequence))
  let unseen = (messages[0]?.sequence ?? 0) - 1
  while (posts.has(unseen)) {
    unseen -= 1
  }
  return messages
    .map((line) => {
      const { id, sequence, rootSequence } = line
      const head = headOf.get(line) ?? id
      const place: Place =
        places.get(head) ??
        (isWoken(head) || rootSequence === undefined ? [unseen, 0, sequence] : [rootSequence, 0, 0])
      places.set(head, place)
      return { line, place }
    })
    .sort(
      ({ line: a, place: left }, { line: b, place: right }) =>
        left[0] - right[0] || left[1] - right[1] || left[2] - right[2] || a.sequence - b.sequence
    )
    .map(({ line }) => line)
}

export type BotGroupRoomRow = BotGroupMessage & { detached?: true }

/** The room's rows: its lines in reading order, each report's reply after the newest line stored
 *  when it finished, its hand-offs after it. Replies stand in the order they finished, so one may
 *  stand between a woken line and that line's hand-offs. */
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
  const detached = new Set(placed.map(({ turn }) => turn.operationId))
  const handoffs = groupedBy(
    ordered.filter((message) => detached.has(handoffParent(message))),
    handoffParent
  )
  const visible = ordered.filter((message) => !handoffs.has(handoffParent(message)))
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

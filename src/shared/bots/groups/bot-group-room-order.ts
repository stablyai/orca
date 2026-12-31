import { groupedBy } from '../../collections/grouped-by'
import { markdownPlainText } from '../../markdown/markdown-plain-text'
import { stripSentImagePromptMarkers } from '../../native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { sliceAtGraphemeCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { botRowMessagePreview } from '../chats/bot-chat-preview-text'
import type { BotGroupMessage, BotGroupPostedReply } from './bot-group-schema'
import { isBotGroupPersonPost } from './bot-group-turn-takeovers'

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

export type BotGroupQuestion = NonNullable<BotGroupMessage['serves']> & {
  /** Only on projected quotes, so the viewer can format the count in its own language. */
  imageCount?: number
}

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
export const editedQuestion = (
  question: BotGroupQuestion,
  edit: string | undefined
): BotGroupQuestion =>
  edit === undefined
    ? question
    : { ...question, text: markdownPlainText(edit), imageCount: undefined }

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
    const question: BotGroupQuestion | undefined = row.serves
    const asked = question?.from?.operationId ?? question?.id ?? row.rootRequestId ?? row.id
    const near = [above?.id, above?.turns.at(-1)?.operationId, answered].includes(asked)
    above = row
    answered = near ? asked : undefined
    const gone = () => !hasEarlier && !rows.some((other) => botGroupRowHolds(other, asked))
    if ((!question?.text && !question?.imageCount) || near || gone()) {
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

/** A finished mail turn can have moved below a newer question while the same member's
 *  next turn is still on that question. Give it the place its saved answer will occupy. */
function latestReports(messages: readonly BotGroupMessage[]) {
  const reports = new Map<string, BotGroupMessage>()
  for (const message of messages) {
    if (!message.serves || !message.id.startsWith('mail:') || !isOwnLine(message)) {
      continue
    }
    const [turn] = message.turns
    if (turn?.placed && turn.mailbox && turn.reply && turn.endedAt !== undefined) {
      reports.set(turn.sessionId, message)
    }
  }
  return reports
}

// Match the saved answer's one-line quote while the live answer is still attached to its post.
function questionFor(message: BotGroupMessage): BotGroupQuestion {
  const images = message.images ?? []
  const prompt = stripSentImagePromptMarkers(message.text, images.length)
  const preview = botRowMessagePreview(prompt)
  if (!preview && images.length > 1) {
    return { id: message.id, imageCount: images.length }
  }
  return {
    id: message.id,
    text: sliceAtGraphemeCodeUnitLimit(preview || images[0]?.name || '', 500)
  }
}

function withPostedReplies(
  messages: readonly BotGroupMessage[],
  replies: readonly BotGroupPostedReply[]
): BotGroupRoomRow[] {
  const ordered = botGroupRoomOrder(messages)
  const reports = latestReports(messages)
  if (!replies.length && !reports.size) {
    return ordered
  }
  const posted = new Map<string, BotGroupPostedReply & { owner?: BotGroupQuestion }>(
    replies.map((reply) => [reply.turn.operationId, reply])
  )
  // An old mail reply's anchor is the question, not the answers that later joined its row.
  const firstReplyAt = new Map<number, number>()
  for (const { order } of posted.values()) {
    firstReplyAt.set(order.after, Math.min(firstReplyAt.get(order.after) ?? Infinity, order.reply))
  }
  const loaded = new Set(messages.map(({ sequence }) => sequence))
  for (const message of messages) {
    const owner = message.author.kind === 'owner' && isBotGroupPersonPost(message)
    const first = firstReplyAt.get(message.sequence)
    for (const turn of message.turns) {
      const reply = posted.get(turn.operationId)
      if (reply) {
        posted.set(turn.operationId, { ...reply, turn: { ...turn, reply: reply.turn.reply } })
      } else if (owner && !turn.openerKeepsTurn && !turn.error && !turn.revoked) {
        // Put pending answers last. Keep a settled answer with no known end in its original place:
        // without `placed`, an unsaved reply can also mean an older build's finished turn.
        const pending =
          turn.placed === true &&
          turn.reply === undefined &&
          turn.outcome === undefined &&
          turn.endedAt === undefined
        const end = turn.endedAt ?? (pending ? Infinity : 0)
        const report = pending ? reports.get(turn.sessionId) : undefined
        const later =
          report && report.sequence > message.sequence && report.serves?.id !== message.id
        if (
          later ||
          (first !== undefined && end > first && (turn.reply !== null || turn.answer !== undefined))
        ) {
          posted.set(turn.operationId, {
            order: { after: later ? report.sequence : message.sequence, reply: end },
            turn,
            owner: questionFor(message)
          })
        }
      }
    }
  }
  if (!posted.size) {
    return ordered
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
    (repliesAtPosition.get(index) ?? []).flatMap(({ order, turn, owner }): BotGroupRoomRow[] => [
      {
        id: `reply:${turn.operationId}`,
        groupId: message.groupId,
        threadId: message.threadId,
        sequence: order.after,
        createdAt: message.createdAt,
        text: '',
        author: { kind: 'bot', id: turn.botId, name: turn.botName },
        turns: [turn],
        ...(owner ? { answersPerson: true as const, serves: owner } : {}),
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

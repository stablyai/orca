import { isQuietBotResult } from '../bot-quiet-result'
import type { BotGroupRoomRow } from './bot-group-room-order'
import type { BotGroupTurn } from './bot-group-schema'

/** A room row, with what bots told each other on the way to each of its turns' answers. */
export type BotGroupFoldedRow = BotGroupRoomRow & {
  /** By the answering turn's operation, in reading order. */
  exchanges?: ReadonlyMap<string, readonly BotGroupRoomRow[]>
}

type Seat = { row: BotGroupRoomRow; turn: BotGroupTurn }

/** The one turn of a line that a member's mail started: a request, or replies the asker read. */
function peerMailTurn(row: BotGroupRoomRow): BotGroupTurn | undefined {
  const { requester, answeredLines, mentioned, detached, turns } = row
  return (requester || answeredLines) && !mentioned && !detached && turns.length === 1
    ? turns[0]
    : undefined
}

const speaks = ({ reply }: BotGroupTurn) => Boolean(reply) && !isQuietBotResult(reply ?? '')

const failed = ({ error, outcome }: BotGroupTurn) =>
  error !== undefined || (outcome !== undefined && outcome !== 'success')

/** Ended well. A member can answer by mail and still be working; a turn that saved no outcome
 *  shows how it went by what it said. */
const succeeded = (turn: BotGroupTurn) =>
  turn.reply !== undefined &&
  !failed(turn) &&
  (turn.outcome === 'success' || speaks(turn) || Boolean(turn.answer?.trim()))

/** Moves what members mailed each other off the timeline and onto the turn that answered with it,
 *  so a request reads as its question and its answer. It follows only links the host saved, into
 *  words the room shows: an exchange still running, failed, or leading to no answer stays whole
 *  where it was, and so does every row of `inPlace`. */
export function foldBotGroupPeerExchanges(
  rows: readonly BotGroupRoomRow[],
  inPlace: readonly BotGroupFoldedRow[] = []
): readonly BotGroupFoldedRow[] {
  if (!rows.some(peerMailTurn)) {
    return rows
  }
  const seats = new Map<string, Seat>()
  const readers = new Map<string, Seat>()
  /** Each line's next one that read replies for the same member and request. */
  const nextReads = new Map<BotGroupRoomRow, Seat>()
  const lastReads = new Map<string, BotGroupRoomRow>()
  for (const row of rows) {
    for (const turn of row.turns) {
      seats.set(turn.operationId, { row, turn })
    }
    const turn = peerMailTurn(row)
    if (turn && row.answeredLines) {
      const seat = { row, turn }
      for (const id of row.answeredLines) {
        // Replies read again after a failed turn follow the read that worked.
        const reader = readers.get(id)
        if (!reader || failed(reader.turn)) {
          readers.set(id, seat)
        }
      }
      const member = `${row.rootRequestId ?? row.id} ${turn.sessionId}`
      const last = lastReads.get(member)
      if (last) {
        nextReads.set(last, seat)
      }
      lastReads.set(member, row)
    }
  }

  /** Where a turn's words went on to: the turn it was steered into, the asker's that read its
   *  answer, or, after reading a reply and saying nothing yet, the member's next read. */
  function next({ row, turn }: Seat): Seat | undefined {
    if (peerMailTurn(row) !== turn) {
      return undefined
    }
    if (turn.keptBy !== undefined) {
      return seats.get(turn.keptBy)
    }
    if (turn.openerKeepsTurn || !succeeded(turn)) {
      return undefined
    }
    return row.requester ? readers.get(row.id) : speaks(turn) ? undefined : nextReads.get(row)
  }

  /** The last words in the room a line led to. Members waiting on each other lead to none. */
  function answerTo(row: BotGroupRoomRow): Seat | undefined {
    const turn = peerMailTurn(row)
    const passed = new Set([turn])
    let answer: Seat | undefined
    for (let seat = turn && next({ row, turn }); seat; seat = next(seat)) {
      if (passed.has(seat.turn)) {
        return undefined
      }
      passed.add(seat.turn)
      if (speaks(seat.turn) && succeeded(seat.turn)) {
        answer = seat
      }
    }
    return answer
  }

  const placed = new Set(inPlace.map(({ id }) => id))
  const answers = new Map<BotGroupRoomRow, string>()
  for (const row of rows) {
    const answer = placed.has(row.id) ? undefined : answerTo(row)
    if (answer) {
      answers.set(row, answer.turn.operationId)
    }
  }
  const staying = new Set(rows.filter((row) => !answers.has(row)).map(({ id }) => id))
  const readsStaying = (row: BotGroupRoomRow) =>
    row.answeredLines?.some((id) => staying.has(id)) === true
  // A read stays with a request it answered, and one that was itself a request keeps its own read.
  for (let held = true; held;) {
    held = false
    for (const row of answers.keys()) {
      if (readsStaying(row)) {
        answers.delete(row)
        staying.add(row.id)
        held = true
      }
    }
  }
  const exchanges = new Map<string, BotGroupRoomRow[]>()
  for (const operationId of answers.values()) {
    exchanges.set(operationId, [])
  }
  // A bot that answers on reading a reply: that line sits with the exchange, above its words.
  const readAndAnswered = (row: BotGroupRoomRow) =>
    !row.requester && !readsStaying(row) && exchanges.has(peerMailTurn(row)?.operationId ?? '')
  for (const row of rows) {
    const answer = answers.get(row)
    if (answer !== undefined) {
      exchanges.get(answer)?.push(row)
    } else if (readAndAnswered(row)) {
      exchanges.get(row.turns[0]!.operationId)?.push({ ...row, turns: [] })
    }
  }
  return rows.flatMap((row): BotGroupFoldedRow[] => {
    if (answers.has(row)) {
      return []
    }
    const own = row.turns.flatMap(({ operationId }) => {
      const exchange = exchanges.get(operationId)
      return exchange ? [[operationId, exchange] as const] : []
    })
    return own.length === 0
      ? [row]
      : [{ ...row, exchanges: new Map(own), ...(readAndAnswered(row) ? { detached: true } : {}) }]
  })
}

/** A room as its reader last saw it: the timeline it was folded from, and what shows. */
export type BotGroupFold = {
  timeline: readonly BotGroupRoomRow[]
  shown: readonly BotGroupFoldedRow[]
  /** Folded under a reader who had scrolled up, so an exchange may still be on the timeline. */
  readerAway: boolean
}

/** Folds the room again as it changes. A reader who has scrolled up may be reading an exchange as
 *  its answer lands, so what they have on the timeline waits until they are back at the end. */
export function nextBotGroupFold(
  previous: BotGroupFold | null,
  timeline: readonly BotGroupRoomRow[],
  readerAway: boolean
): BotGroupFold {
  if (previous?.timeline === timeline && (readerAway || !previous.readerAway)) {
    return previous
  }
  const shown = foldBotGroupPeerExchanges(timeline, readerAway ? previous?.shown : undefined)
  return { timeline, shown, readerAway }
}

/** Where a room draws a row: its own place, or that of the answer it folded into. */
export function botGroupFoldedRowIndex(rows: readonly BotGroupFoldedRow[], id: string): number {
  const own = rows.findIndex((row) => row.id === id)
  return own === -1
    ? rows.findIndex(({ exchanges }) =>
        [...(exchanges?.values() ?? [])].some((exchange) => exchange.some((row) => row.id === id))
      )
    : own
}

/** Everyone but the answering bot who took part, once each, in the order they came in. */
export function botGroupExchangeNames(
  exchange: readonly BotGroupRoomRow[],
  answeringBotId: string
): string[] {
  const names = new Map<string, string>()
  for (const { requester, answeredBy, turns } of exchange) {
    const worked = turns.map(({ botId, botName }) => ({ id: botId, name: botName }))
    for (const bot of [requester, ...worked, answeredBy]) {
      if (bot && bot.id !== answeringBotId) {
        names.set(bot.id, bot.name)
      }
    }
  }
  return [...names.values()]
}

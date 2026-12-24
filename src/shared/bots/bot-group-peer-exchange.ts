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

  const byId = new Map(rows.map((row) => [row.id, row]))
  const placed = new Set(inPlace.map(({ id }) => id))
  /** Members that read each other's replies go round in a loop, whose lines all stay. */
  const looped = new Set<BotGroupTurn>()
  const walked = new Set<BotGroupTurn>()
  for (const row of rows) {
    const turn = peerMailTurn(row)
    const way: BotGroupTurn[] = []
    let seat: Seat | undefined = turn && { row, turn }
    while (seat && !walked.has(seat.turn)) {
      walked.add(seat.turn)
      way.push(seat.turn)
      seat = next(seat)
    }
    const back = seat ? way.indexOf(seat.turn) : -1
    if (back !== -1) {
      way.slice(back).forEach((each) => looped.add(each))
    }
  }
  const staying = new Set(
    rows.filter((row) => {
      const turn = peerMailTurn(row)
      return !turn || placed.has(row.id) || looped.has(turn)
    })
  )
  /** Reads of a request that stays: one running, failed, or on a page not loaded yet. */
  const waiting = new Set<BotGroupRoomRow>()
  const homes = new Map<BotGroupRoomRow, Seat | null>()

  /** The words a line folds into: the first on its way that stay in the room. Null if it stays. */
  function homeOf(row: BotGroupRoomRow): Seat | null {
    const way: { from: BotGroupRoomRow; to: Seat }[] = []
    let at = row
    while (!homes.has(at)) {
      const turn = staying.has(at) || waiting.has(at) ? undefined : peerMailTurn(at)
      const to = turn && next({ row: at, turn })
      if (!to) {
        homes.set(at, null)
        break
      }
      way.push({ from: at, to })
      at = to.row
    }
    let home = homes.get(at) ?? null
    for (let step = way.pop(); step; step = way.pop()) {
      const { from, to } = step
      const says = speaks(to.turn) && succeeded(to.turn) && !waiting.has(to.row)
      home ??= says ? to : null
      homes.set(from, home)
    }
    return home
  }

  // A read and the requests it answered fold together, so each one that stays can keep others.
  for (let count = -1; count !== waiting.size;) {
    count = waiting.size
    homes.clear()
    for (const row of rows) {
      const kept = row.answeredLines?.some((id) => {
        const asked = byId.get(id)
        return !asked || !homeOf(asked)
      })
      if (kept) {
        waiting.add(row)
      }
    }
  }
  const exchanges = new Map<string, BotGroupRoomRow[]>()
  for (const row of rows) {
    const home = homeOf(row)
    if (home) {
      exchanges.set(home.turn.operationId, [])
    }
  }
  // A bot that answers on reading a reply: that line sits with the exchange, above its words.
  const readAndAnswered = (row: BotGroupRoomRow) =>
    !row.requester && exchanges.has(peerMailTurn(row)?.operationId ?? '')
  for (const row of rows) {
    const home = homeOf(row)
    if (home) {
      exchanges.get(home.turn.operationId)?.push(row)
    } else if (readAndAnswered(row)) {
      exchanges.get(row.turns[0]!.operationId)?.push({ ...row, turns: [] })
    }
  }
  return rows.flatMap((row): BotGroupFoldedRow[] => {
    if (homeOf(row)) {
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

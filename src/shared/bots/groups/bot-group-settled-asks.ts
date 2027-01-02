import { isQuietBotResult } from '../../bot-quiet-result'
import type { BotGroupRoomRow } from './bot-group-room-order'
import type { BotGroupTurn } from './bot-group-schema'
import { botGroupTurnHasSavedEnd } from './bot-group-turn-end'

const endedWell = (turn: BotGroupTurn) =>
  botGroupTurnHasSavedEnd(turn) &&
  turn.error === undefined &&
  (turn.outcome === undefined || turn.outcome === 'success')

/** In the room, or to the member that asked it. */
const speaks = ({ reply, answer }: BotGroupTurn) =>
  answer !== undefined || (Boolean(reply) && !isQuietBotResult(reply ?? ''))

/** Questions between members that have served: answered, the answer read, and the asker spoke after them. One
 *  still open, failed or leading to no words is not among them, nor is work handed over, whose answer is for
 *  the room. */
export function settledBotGroupAsks(rows: readonly BotGroupRoomRow[]): ReadonlySet<string> {
  const settled = new Set<string>()
  // What stands below the row at hand, per request: who spoke, and who read whose answer.
  const below = new Set<string>()
  for (const row of rows.toReversed()) {
    const request = row.serves?.id ?? row.rootRequestId ?? row.id
    const { requester, answeredBy, turns } = row
    if (
      requester?.answerFolds &&
      turns.length === 1 &&
      turns[0].answer !== undefined &&
      endedWell(turns[0]) &&
      below.has(`${request} ${requester.id} spoke`) &&
      below.has(`${request} ${requester.id} read ${turns[0].botId}`)
    ) {
      settled.add(row.id)
    }
    for (const turn of turns) {
      if (speaks(turn)) {
        below.add(`${request} ${turn.botId} spoke`)
      }
    }
    if (answeredBy && row.author.kind === 'bot' && turns.every(endedWell)) {
      below.add(`${request} ${row.author.id} read ${answeredBy.id}`)
    }
  }
  return settled
}

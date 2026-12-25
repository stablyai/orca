// Which post each turn Orca carried on is shown under, for the journal index.
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../agent-session/journal/agent-session-journal-types'
import {
  botGroupTurnNamesSend,
  botGroupWakeDidNoWork,
  indexAnsweredTurns
} from './bot-group-turn-operations'
import { botGroupSendOperation, type indexTurnTakeovers } from './bot-group-turn-takeovers'

type TurnTakeovers = ReturnType<typeof indexTurnTakeovers>

export function indexCarriedOnTurns({
  continues,
  turnAnchors,
  openers,
  items,
  byTurn,
  lastTakeover,
  turnOf
}: {
  continues: readonly AgentJournalSubmission[]
  turnAnchors: ReadonlyMap<string, string>
  openers: TurnTakeovers['openers']
  items: ReadonlyMap<string, AgentJournalRenderItem>
  byTurn: ReadonlyMap<string, AgentJournalRenderItem[]>
  lastTakeover: (turnId: string) => { operationId: string } | undefined
  turnOf: (operationId: string) => string | undefined
}) {
  const carriedOn = new Map<string, AgentJournalRenderItem[][]>()
  let turnPresence: Map<readonly AgentJournalRenderItem[], boolean> | undefined
  function hasTurn(rows: readonly AgentJournalRenderItem[]): boolean {
    turnPresence ??= new Map()
    const known = turnPresence.get(rows)
    if (known !== undefined) {
      return known
    }
    const recorded = rows.some((row) => row.body.kind === 'turn')
    turnPresence.set(rows, recorded)
    return recorded
  }
  const continuationOwners = new Map<string, string>()
  const answeredTurns = continues.length
    ? indexAnsweredTurns(
        turnAnchors,
        openers,
        (turnId) => lastTakeover(turnId) !== undefined,
        (turnId) =>
          !botGroupTurnNamesSend(items.get(turnId)) &&
          !botGroupWakeDidNoWork(items.get(turnId), byTurn.get(turnId) ?? [])
      )
    : undefined
  for (const send of continues) {
    const turnId = turnOf(send.clientMessageId)
    const answered = turnId && answeredTurns?.get(turnId)
    if (!answered) {
      continue
    }
    const opener = openers.get(answered)
    const operation =
      lastTakeover(answered)?.operationId ?? (opener && botGroupSendOperation(opener))
    if (operation) {
      const rows = byTurn.get(turnId)
      if (rows) {
        const turns = carriedOn.get(operation) ?? []
        turns.push(rows)
        carriedOn.set(operation, turns)
      }
      continuationOwners.set(turnId, operation)
    }
  }
  return { carriedOn, continuationOwners, hasTurn }
}

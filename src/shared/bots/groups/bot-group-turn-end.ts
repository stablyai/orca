import type { BotGroupLiveReader } from './bot-group-journal'
import type { AgentJournalRenderItem } from '../../agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurnOutcome } from '../../agent-session/lifecycle/records/agent-session-turn-record'
import {
  agentTurnVerdict,
  type AgentTurnOutcome
} from '../../agent-status/lifecycle/agent-turn-outcome'
import type { BotGroupTurn } from './bot-group-schema'

export type BotGroupSavedTurnStatus =
  | { workedSeconds: number; verdict?: AgentTurnOutcome }
  | { ended: true }

export type BotGroupSavedTurnNoReplyKind = 'stopped' | 'no-reply' | 'continued'

/** Extract persisted end fields from a settled journal turn row. */
export function botGroupTurnEndFields({
  body,
  recoveredAt,
  observedAt
}: Pick<AgentJournalRenderItem, 'body' | 'recoveredAt' | 'observedAt'>): Pick<
  BotGroupTurn,
  'outcome' | 'durationMs' | 'endedAt'
> {
  if (body.kind !== 'turn' || body.state === 'running') {
    return {}
  }
  const outcome =
    agentTurnVerdict({ state: body.state, outcome: readAgentJournalTurnOutcome(body) }) ?? undefined
  const durationMs =
    typeof body.durationMs === 'number' && Number.isFinite(body.durationMs) && body.durationMs >= 0
      ? body.durationMs
      : typeof body.completedAt === 'number' &&
          typeof body.startedAt === 'number' &&
          Number.isFinite(body.completedAt) &&
          Number.isFinite(body.startedAt) &&
          body.completedAt >= body.startedAt
        ? body.completedAt - body.startedAt
        : undefined
  return {
    ...(outcome !== undefined ? { outcome } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    // A revised row keeps its start in `observedAt`; recovery dates the end it could not prove.
    endedAt: Math.max(body.completedAt ?? recoveredAt ?? observedAt, body.startedAt ?? 0)
  }
}

/** Whether the room record already carries a settled turn outcome or reply. */
export function botGroupTurnHasSavedEnd(turn: Pick<BotGroupTurn, 'reply' | 'outcome'>): boolean {
  return turn.reply !== undefined || turn.outcome !== undefined
}

/** Shared status derivation for a settled room turn when its journal lifecycle row is not loaded. */
export function botGroupSavedTurnStatus(
  turn: Pick<BotGroupTurn, 'reply' | 'outcome' | 'durationMs'>
): BotGroupSavedTurnStatus | null {
  if (!botGroupTurnHasSavedEnd(turn)) {
    return null
  }
  if (
    typeof turn.durationMs === 'number' &&
    Number.isFinite(turn.durationMs) &&
    turn.durationMs >= 0
  ) {
    return {
      workedSeconds: turn.durationMs / 1000,
      ...(turn.outcome !== undefined ? { verdict: turn.outcome } : {})
    }
  }
  return { ended: true }
}

/** Fallback copy kind when a turn ended with `reply === null` and no loaded rows explain it. */
export function botGroupSavedTurnNoReplyKind(
  turn: Pick<BotGroupTurn, 'reply' | 'outcome' | 'continuedBy'>
): BotGroupSavedTurnNoReplyKind | null {
  if (turn.reply !== null) {
    return null
  }
  if (turn.continuedBy !== undefined) {
    return 'continued'
  }
  return turn.outcome === 'cancellation' ||
    turn.outcome === 'superseded' ||
    turn.outcome === 'interruption'
    ? 'stopped'
    : 'no-reply'
}

const EMPTY_ITEMS: AgentJournalRenderItem[] = []

/** Only the latest post is still working while the shared turn runs. `openerKeepsTurn`: the turn
 *  stays with the opener. Keep one working status even if the opener is outside the page. */
export function readBotGroupDisplayTurn(saved: BotGroupTurn, read?: BotGroupLiveReader) {
  if (saved.frozenItems || !read) {
    return {
      turn: saved,
      journalItems: saved.frozenItems ?? EMPTY_ITEMS,
      openerKeepsTurn: saved.openerKeepsTurn === true,
      workingElsewhere: false
    }
  }
  const { operationId, workerDispatchIds } = saved
  const stretch = read.stretch?.(operationId, workerDispatchIds)
  const journalItems = stretch?.items ?? read(operationId, workerDispatchIds)
  if (stretch?.carryingOn) {
    const turn: BotGroupTurn = {
      ...saved,
      reply: undefined,
      outcome: undefined,
      durationMs: undefined,
      endedAt: undefined
    }
    return { turn, journalItems, openerKeepsTurn: false, workingElsewhere: false }
  }
  const turn =
    stretch?.continuedBy && saved.reply === undefined
      ? { ...saved, continuedBy: stretch.continuedBy, reply: null }
      : saved
  return {
    turn,
    journalItems,
    openerKeepsTurn: saved.openerKeepsTurn === true || stretch?.openerKeepsTurn === true,
    workingElsewhere: stretch?.workingElsewhere === true
  }
}

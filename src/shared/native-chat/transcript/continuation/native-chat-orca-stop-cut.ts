// Derive Orca-stop cuts from the journal for Continue; never store them. Host rechecks under the session lock before sending.

import {
  isUnplannedAgentSessionOrcaStop,
  readAgentSessionOrcaStop,
  type AgentSessionOrcaStopCause
} from '../../../agent-session/lifecycle/stopping/agent-session-orca-stop'
import type { AgentSessionLatestTurn } from '../../../agent-session/agent-session-wire'
import { isRootAgentJournalItem } from '../../../agent-session/journal/agent-session-journal-producer'
import { readWholeAgentSessionFailureFact } from '../../../agent-session/failures/agent-session-failure'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnLifecycle } from '../../../agent-session/journal/agent-journal-turn-lifecycle'
import {
  agentJournalCardReturnedItemIds,
  type AgentJournalCardSubmission
} from '../../../agent-session/requests/agent-session-queued-submission'
import { agentJournalSubmissionKey } from '../../../agent-session/journal/agent-session-journal-item-key'
import { STALE_SESSION_ROW_PREFIX } from '../../../agent-session/lifecycle/stopping/agent-session-stop-row-identity'
import { isStructuredAgentSessionCommandTurnId } from '../../../agent-session/view/structured-agent-session-command-turn-identity'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../../agent-session/lifecycle/records/agent-session-turn-record'
import {
  agentTurnVerdict,
  type AgentTurnOutcome
} from '../../../agent-status/lifecycle/agent-turn-outcome'
import {
  commandTurnsOf,
  type AgentJournalBodyLookup
} from '../../../agent-session/requests/structured-agent-session-command-entry'
import { isCrossProviderHarnessSwitchStatus } from '../../../agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import {
  isStructuredAgentSessionNonRequestRow,
  type StructuredAgentSessionLatestRequest
} from '../../../agent-session/requests/structured-agent-session-latest-request'
import {
  isStructuredAgentSessionWakeNoticeRow,
  isStructuredAgentSessionWakeTurn
} from '../../../agent-session/requests/structured-agent-session-wake-turn'

// Dedupe shutdown rows by stopped child; preserve the legacy prefix so older clients add no duplicate notice.
export function orcaShutdownRowClientMessageId(
  sessionId: string,
  fence: number,
  generation: string
): string {
  return `${STALE_SESSION_ROW_PREFIX}${sessionId}:shutdown-${fence}-${generation}`
}

export function orcaStopCauseOfRow(item: AgentJournalRenderItem): AgentSessionOrcaStopCause | null {
  return item.body.kind === 'status'
    ? (readAgentSessionOrcaStop(item.body.orcaStop)?.cause ?? null)
    : null
}

export type NativeChatOrcaStopCut = {
  turnItemId: string
  cause: AgentSessionOrcaStopCause
}

type NativeChatTurnScanOptions = {
  ignoreUnconfirmedPending?: boolean
  /** A conversation command (e.g. /compact) counts as a request and its turn as the latest
   *  turn; only steers are skipped. */
  countCommandTurns?: boolean
  /** The host's newest turn record: a long turn's own row can predate the loaded tail. */
  latestTurn?: AgentSessionLatestTurn | null
}

export function refusedUsageLimitContinue(
  send: Pick<AgentJournalSubmission, 'origin' | 'dispatchState' | 'handoverRecorded' | 'rejection'>
): boolean {
  // Only a host continuation positively refused before delivery can leave the old cut open.
  if (send.origin !== 'host' || send.dispatchState !== 'rejected' || !send.handoverRecorded) {
    return false
  }
  const failure = readWholeAgentSessionFailureFact(send.rejection)
  return (
    (failure?.kind === 'notDelivered' || failure?.kind === 'accountSwitchInProgress') &&
    failure.neverReachedAgent === true &&
    failure.refusal?.code === 'agent_session_operation_invalid' &&
    failure.refusal.details?.reason === 'continuationSuperseded'
  )
}

/** Latest root turn only if no later request or in-flight send exists; steers, conversation commands and sends a queued card took back do not count as new requests.
 *  When `ignoreUnconfirmedPending` is true, pending/unknown write-ahead submissions do not supersede
 *  the turn until confirmed accepted or a newer turn appears in the journal. */
export function latestNativeChatTurnSinceRequest(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalCardSubmission[],
  /** With an indexed body read, only the turns this scan reaches are checked, not all history. */
  bodyOf?: AgentJournalBodyLookup,
  /** Each row the scan passes before it reaches the turn, newest first. */
  onPassed?: (item: AgentJournalRenderItem) => void,
  options?: NativeChatTurnScanOptions
): { turnItem: AgentJournalRenderItem; verdict: AgentTurnOutcome | null } | null {
  const scan = scanNativeChatTurnSinceRequest(items, submissions, bodyOf, onPassed, options)
  if (scan.kind === 'turn') {
    return turnWithVerdict(scan.turnItem, scan.turn)
  }
  // No request or turn row in the tail, so every loaded row is newer than the host's latest turn.
  // Its command entry is off the tail too, so only its turn id can mark it as a command turn.
  const unloaded = options?.latestTurn
  if (
    scan.kind === 'request' ||
    !unloaded ||
    (!options?.countCommandTurns && isStructuredAgentSessionCommandTurnId(unloaded.turn.turnId))
  ) {
    return null
  }
  const { itemId, observedAt, turn } = unloaded
  return turnWithVerdict(
    { itemId, revision: 0, sequence: 0, observedAt, body: { kind: 'turn', ...turn } },
    turn
  )
}

/** Rows a client reads back past a no-work wake turn to reach the turn before it. */
export const NATIVE_CHAT_WAKE_TURN_LOOKBACK_ROWS = 1_000

/** The loaded rows reach back only to a no-work wake turn. The host's newest turn is then that
 *  wake turn, so the turn before it (a long turn whose own row predates the rows) needs older rows. */
export function nativeChatTurnScanNeedsOlderRows(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalCardSubmission[],
  latestTurn: AgentSessionLatestTurn | null | undefined
): boolean {
  if (
    !latestTurn ||
    !isStructuredAgentSessionWakeTurn(latestTurn.itemId, latestTurn.turn) ||
    items.length >= NATIVE_CHAT_WAKE_TURN_LOOKBACK_ROWS
  ) {
    return false
  }
  const scan = scanNativeChatTurnSinceRequest(items, submissions, undefined, undefined, {
    ignoreUnconfirmedPending: true
  })
  return scan.kind === 'exhausted' && scan.skippedWakeTurn
}

function scanNativeChatTurnSinceRequest(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalCardSubmission[],
  bodyOf: AgentJournalBodyLookup | undefined,
  onPassed: ((item: AgentJournalRenderItem) => void) | undefined,
  options: NativeChatTurnScanOptions | undefined
):
  | { kind: 'turn'; turnItem: AgentJournalRenderItem; turn: AgentJournalTurnLifecycle }
  | { kind: 'request' }
  | { kind: 'exhausted'; skippedWakeTurn: boolean } {
  const ignoreUnconfirmedPending = options?.ignoreUnconfirmedPending === true
  if (
    !ignoreUnconfirmedPending &&
    submissions.some((submission) => submission.dispatchState === 'pending')
  ) {
    return { kind: 'request' }
  }
  const commandTurns = options?.countCommandTurns ? null : commandTurnsOf(items, bodyOf)
  const ignoredSubmissionIds = agentJournalCardReturnedItemIds(submissions)
  for (const submission of submissions) {
    if (
      refusedUsageLimitContinue(submission) ||
      (ignoreUnconfirmedPending &&
        (submission.dispatchState === 'pending' || submission.dispatchState === 'unknown'))
    ) {
      ignoredSubmissionIds.add(agentJournalSubmissionKey(submission.clientMessageId))
    }
  }
  let workedTurns: ReturnType<typeof workedTurnsAfter> | undefined
  let skippedWakeTurn = false
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!
    onPassed?.(item)
    if (isCrossProviderHarnessSwitchStatus(item.body)) {
      return { kind: 'request' }
    }
    if (
      !isRootAgentJournalItem(item) ||
      (commandTurns === null
        ? isSteerRow(item)
        : isStructuredAgentSessionNonRequestRow(item, commandTurns)) ||
      ignoredSubmissionIds.has(item.itemId)
    ) {
      continue
    }
    if (item.body.kind === 'message' && item.body.role === 'user') {
      return { kind: 'request' }
    }
    const turn = readAgentJournalTurn(item.body)
    if (!turn) {
      continue
    }
    // A wake turn holding only its task's notices answers nothing, as the host's cuts read it.
    if (isStructuredAgentSessionWakeTurn(item.itemId, turn)) {
      workedTurns ??= workedTurnsAfter(items)
      if (!workedTurns.has(item.itemId, index)) {
        skippedWakeTurn = true
        continue
      }
    }
    return { kind: 'turn', turnItem: item, turn }
  }
  return { kind: 'exhausted', skippedWakeTurn }
}

/** Turns with agent work in the rows after a turn row, which hold its rows. Built only once the
 *  scan reaches a wake turn and grown as it moves back, so a run of wake turns stays linear. */
function workedTurnsAfter(items: readonly AgentJournalRenderItem[]) {
  const worked = new Set<string>()
  let from = items.length
  return {
    has(turnItemId: string, turnIndex: number): boolean {
      for (; from > turnIndex + 1; from -= 1) {
        const row = items[from - 1]!
        if (row.turnScope?.kind === 'turn' && !isStructuredAgentSessionWakeNoticeRow(row)) {
          worked.add(row.turnScope.turnItemId)
        }
      }
      return worked.has(turnItemId)
    }
  }
}

function turnWithVerdict(
  turnItem: AgentJournalRenderItem,
  turn: AgentJournalTurnLifecycle
): { turnItem: AgentJournalRenderItem; verdict: AgentTurnOutcome | null } {
  return {
    turnItem,
    verdict: agentTurnVerdict({ state: turn.state, outcome: readAgentJournalTurnOutcome(turn) })
  }
}

function isSteerRow(item: AgentJournalRenderItem): boolean {
  return (
    item.body.kind === 'message' && item.body.role === 'user' && item.turnScope?.kind === 'turn'
  )
}

export function findInNativeChatTurn<T>(
  items: readonly AgentJournalRenderItem[],
  turnItemId: string,
  read: (item: AgentJournalRenderItem) => T | null
): T | null {
  for (const item of items) {
    const inTurn = item.turnScope?.kind === 'turn' && item.turnScope.turnItemId === turnItemId
    const found = inTurn ? read(item) : null
    if (found !== null) {
      return found
    }
  }
  return null
}

export function latestNativeChatOrcaStopCut(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalCardSubmission[],
  bodyOf?: AgentJournalBodyLookup,
  latestTurn?: AgentSessionLatestTurn | null
): NativeChatOrcaStopCut | null {
  // A turn's rows follow its turn row, so the one scan that finds the turn passes its stop row.
  const causes = new Map<string, AgentSessionOrcaStopCause>()
  const latest = latestNativeChatTurnSinceRequest(
    items,
    submissions,
    bodyOf,
    (item) => {
      const cause = item.turnScope?.kind === 'turn' ? orcaStopCauseOfRow(item) : null
      // Newest first, so the last write is the turn's first stop row, as the SQL reader picks.
      if (cause && item.turnScope?.kind === 'turn') {
        causes.set(item.turnScope.turnItemId, cause)
      }
    },
    { latestTurn }
  )
  if (!latest || latest.verdict !== 'interruption') {
    return null
  }
  const turnItemId = latest.turnItem.itemId
  const cause = causes.get(turnItemId)
  return cause ? { turnItemId, cause } : null
}

/** Intentional shutdown is cancellation in status; retain raw cut verdicts for Continue. */
export function nativeChatStatusTurnOutcome(
  request: StructuredAgentSessionLatestRequest | null,
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalCardSubmission[],
  bodyOf?: AgentJournalBodyLookup
): AgentTurnOutcome | null {
  const verdict = request
    ? agentTurnVerdict({ state: request.turnState, outcome: request.outcome })
    : null
  const stop =
    verdict === 'interruption' ? latestNativeChatOrcaStopCut(items, submissions, bodyOf) : null
  return nativeChatStatusRequestOutcome(request, stop)
}

/** Named database readers supply the same selected cut without rendering the chat. */
export function nativeChatStatusRequestOutcome(
  request: StructuredAgentSessionLatestRequest | null,
  stop: NativeChatOrcaStopCut | null
): AgentTurnOutcome | null {
  const verdict = request
    ? agentTurnVerdict({ state: request.turnState, outcome: request.outcome })
    : null
  return verdict === 'interruption' && stop && !isUnplannedAgentSessionOrcaStop(stop.cause)
    ? 'cancellation'
    : verdict
}

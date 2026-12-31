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
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnLifecycle } from '../../../agent-session/journal/agent-journal-turn-lifecycle'
import {
  agentJournalCardReturnedItemIds,
  agentJournalSubmissionProvenUnwritten,
  type AgentJournalCardSubmission
} from '../../../agent-session/requests/agent-session-queued-submission'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../../../agent-session/journal/agent-session-journal-item-key'
import { structuredAgentSessionStartFailureRowIdentity } from '../../../agent-session/failures/structured-agent-session-start-failure-row-key'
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
  /** Latest proven-unwritten refused restart continuation after this cut, if any. */
  refusedContinuationId?: string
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

/** Only a host restart continuation proven unwritten before delivery can leave the Orca-stop cut open. */
export function refusedRestartContinuation(
  send: Pick<
    AgentJournalSubmission,
    | 'origin'
    | 'dispatchState'
    | 'handoverRecorded'
    | 'handedOverAt'
    | 'rejection'
    | 'answeredInTurn'
  >,
  body: AgentJournalItemBody | null | undefined
): boolean {
  return (
    send.origin === 'host' &&
    send.dispatchState === 'rejected' &&
    !send.answeredInTurn &&
    agentJournalSubmissionProvenUnwritten(send) &&
    body?.kind === 'message' &&
    body.role === 'user' &&
    body.origin === 'restart-continuation'
  )
}

function classifyTurnSinceRequestSubmissions(
  submissions: readonly (AgentJournalCardSubmission & Pick<AgentJournalSubmission, 'origin'>)[],
  ignoreUnconfirmedPending: boolean,
  collectRefusedRestarts: boolean
) {
  const ignoredSubmissionIds = agentJournalCardReturnedItemIds(submissions)
  let refusedRestartCandidates: Map<string, AgentJournalCardSubmission> | undefined
  for (const submission of submissions) {
    if (
      refusedUsageLimitContinue(submission) ||
      (ignoreUnconfirmedPending &&
        (submission.dispatchState === 'pending' || submission.dispatchState === 'unknown'))
    ) {
      ignoredSubmissionIds.add(agentJournalSubmissionKey(submission.clientMessageId))
    } else if (
      collectRefusedRestarts &&
      submission.origin === 'host' &&
      submission.dispatchState === 'rejected'
    ) {
      refusedRestartCandidates ??= new Map()
      refusedRestartCandidates.set(
        agentJournalSubmissionKey(submission.clientMessageId),
        submission
      )
    }
  }
  return { ignoredSubmissionIds, refusedRestartCandidates }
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
  options?: {
    onUnloadedRequest?: () => void
    ignoreUnconfirmedPending?: boolean
    usageLimitOfRow?: (row: AgentJournalRenderItem) => unknown
    /** A conversation command (e.g. /compact) counts as a request and its turn as the latest
     *  turn; only steers are skipped. */
    countCommandTurns?: boolean
    /** The host's newest turn record: a long turn's own row can predate the loaded tail. */
    latestTurn?: AgentSessionLatestTurn | null
    /** Opt-in for Orca-stop cut: skips proven-unwritten refused restart continuations, invoked newest-first. */
    onRefusedRestartContinuation?: (clientMessageId: string) => void
  }
): { turnItem: AgentJournalRenderItem; verdict: AgentTurnOutcome | null } | null {
  const ignoreUnconfirmedPending = options?.ignoreUnconfirmedPending === true
  if (
    !ignoreUnconfirmedPending &&
    submissions.some((submission) => submission.dispatchState === 'pending')
  ) {
    return null
  }
  const onRefusedRestart = options?.onRefusedRestartContinuation
  const commandTurns = options?.countCommandTurns ? null : commandTurnsOf(items, bodyOf)
  const { ignoredSubmissionIds, refusedRestartCandidates } = classifyTurnSinceRequestSubmissions(
    submissions,
    ignoreUnconfirmedPending,
    onRefusedRestart !== undefined
  )
  let skipReports: boolean | undefined
  let workedTurns: ReturnType<typeof workedTurnsAfter> | undefined
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!
    onPassed?.(item)
    if (isCrossProviderHarnessSwitchStatus(item.body)) {
      return null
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
      const refused = refusedRestartCandidates?.get(item.itemId)
      if (refused && refusedRestartContinuation(refused, item.body)) {
        onRefusedRestart?.(refused.clientMessageId)
        continue
      }
      return null
    }
    const turn = readAgentJournalTurn(item.body)
    if (!turn) {
      continue
    }
    // A background report answers its task, leaving the person's request open.
    if (isStructuredAgentSessionWakeTurn(item.itemId, turn)) {
      if (turn.originCallIds?.length && options?.usageLimitOfRow) {
        skipReports ??=
          hasLimitSinceRequest(items, ignoredSubmissionIds, options.usageLimitOfRow) ??
          !!options.onUnloadedRequest
        if (skipReports) {
          continue
        }
      }
      workedTurns ??= workedTurnsAfter(items)
      if (!workedTurns.has(item.itemId, index)) {
        continue
      }
    }
    return turnWithVerdict(item, turn)
  }
  options?.onUnloadedRequest?.()
  // No request or turn row in the tail, so every loaded row is newer than the host's latest turn.
  // Its command entry is off the tail too, so only its turn id can mark it as a command turn.
  const unloaded = options?.latestTurn
  if (
    !unloaded ||
    (commandTurns !== null && isStructuredAgentSessionCommandTurnId(unloaded.turn.turnId))
  ) {
    return null
  }
  const { itemId, observedAt, turn } = unloaded
  return turnWithVerdict(
    { itemId, revision: 0, sequence: 0, observedAt, body: { kind: 'turn', ...turn } },
    turn
  )
}

function hasLimitSinceRequest(
  items: readonly AgentJournalRenderItem[],
  ignored: ReadonlySet<string>,
  usageLimitOfRow: (row: AgentJournalRenderItem) => unknown
) {
  for (let i = items.length - 1; i >= 0; i--) {
    const row = items[i]!
    if (row.body.kind === 'status' && usageLimitOfRow(row)) {
      return true
    }
    if (
      row.body.kind === 'message' &&
      row.body.role === 'user' &&
      !row.body.command &&
      isRootAgentJournalItem(row) &&
      !ignored.has(row.itemId)
    ) {
      return false
    }
  }
  return undefined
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
  let refusedContinuationId: string | undefined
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
    {
      latestTurn,
      onRefusedRestartContinuation: (id) => {
        refusedContinuationId ??= id
      }
    }
  )
  if (!latest || latest.verdict !== 'interruption') {
    return null
  }
  const turnItemId = latest.turnItem.itemId
  const cause = causes.get(turnItemId)
  return cause
    ? { turnItemId, cause, ...(refusedContinuationId ? { refusedContinuationId } : {}) }
    : null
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

const canonicalJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, Reflect.get(x, k)])
        )
      : x
  )

export const inRestartScope = (scope: AgentJournalRenderItem['turnScope'], stopTurnId: string) =>
  scope?.kind === 'thread' || (scope?.kind === 'turn' && scope.turnItemId === stopTurnId)

export function matchesRestartStartFailure(
  item: AgentJournalRenderItem,
  body: Extract<AgentJournalRenderItem['body'], { kind: 'status' }>,
  stopTurnId: string,
  sub: AgentJournalSubmission,
  byId: ReadonlyMap<string, AgentJournalSubmission>
): boolean {
  const id = parseAgentJournalItemKey(item.itemId)
  const key =
    id?.provider === 'orca' && id.clientMessageId.startsWith('start-failure:')
      ? id.clientMessageId.slice('start-failure:'.length)
      : undefined
  if (!key || !inRestartScope(item.turnScope, stopTurnId)) {
    return false
  }
  const exact =
    item.itemId ===
    agentJournalItemKey(structuredAgentSessionStartFailureRowIdentity(sub.clientMessageId))
  if (!exact && byId.has(agentJournalSubmissionKey(key))) {
    return false
  }
  const rowFact = readWholeAgentSessionFailureFact(body.failure)
  const subFact = readWholeAgentSessionFailureFact(sub.rejection)
  const same = Boolean(rowFact && subFact && canonicalJson(rowFact) === canonicalJson(subFact))
  // Generation fallback requires positive fact evidence from both the row and the submission.
  return exact ? !rowFact || !subFact || same : same
}

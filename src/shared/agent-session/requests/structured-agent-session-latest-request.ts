// Sidebar request/verdict/preview share this read: a turn or refused send is a request; steers belong to their turn, and commands are not requests.

import type {
  AgentJournalRenderItem,
  AgentJournalSubmission,
  AgentJournalTurnLifecycle,
  AgentJournalTurnLifecycleState
} from '../journal/agent-session-journal-types'
import type { AgentJournalTurnOutcome } from '../../agent-status/lifecycle/agent-turn-outcome'
import {
  readAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '../failures/agent-session-failure'
import { agentJournalSubmissionKey } from '../journal/agent-session-journal-item-key'
import { connectorMessageShownBlocks } from '../../connector-asker-prompt'
import { isRootAgentJournalItem } from '../journal/agent-session-journal-producer'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../lifecycle/records/agent-session-turn-record'
import { classifyDispatchRejection } from './structured-agent-session-dispatch-rejection'
import { isUnansweredStructuredAgentSessionDispatch } from './structured-agent-session-unanswered-dispatch'
import {
  commandTurnsOf,
  isStructuredAgentSessionCommandEntry,
  isStructuredAgentSessionCommandRow,
  structuredAgentSessionCommandTurnItemIds,
  type AgentJournalBodyLookup
} from './structured-agent-session-command-entry'
import type { NativeChatBlock } from '../../native-chat/native-chat-types'
import { isQuietAssistantRow, rootAssistantProse } from './structured-agent-session-assistant-prose'
import { structuredAgentSessionTurnLatestAnswer } from './structured-agent-session-turn-reply'
import { tookOverPrompt } from '../../native-chat/took-over-notice'
import { BOT_CREATED_STATUS_LABEL } from '../../bot-created-kickoff'
import { stripQuietBotMarker } from '../../bot-quiet-result'
import { antigravityUserDisplayText } from '../view/messages/antigravity-orca-context-prefix'
import { claudeSavedPromptBlocks } from '../view/messages/claude-saved-prompt'

export { rootAssistantProse }

export type StructuredAgentSessionLatestRequest = {
  kind: 'turn' | 'refused-send'
  /** The turn's id, or the refused send's journal item key. Unique only within its kind. */
  id: string
  /** A provider can reuse a turn ID after the prior turn has ended. */
  startedAt?: number
  /** The turn's lifecycle state: what the host observed of it. Null for a refused send. */
  turnState: AgentJournalTurnLifecycleState | null
  /** The provider's verdict. Null while the turn runs, and for a turn whose end carried none. */
  outcome: AgentJournalTurnOutcome | null
  /** When it settled: the turn's end, or the refusal. Undefined while it runs. */
  settledAt: number | undefined
  /** The agent opened this turn itself (e.g. woken by a background task) and the user steered nothing into it. */
  selfStarted?: true
}

/** Commands and steers have no independent request; their turns own any response. */
export function isStructuredAgentSessionNonRequestRow(
  item: Pick<AgentJournalRenderItem, 'itemId' | 'body' | 'turnScope'>,
  commandTurnItemIds: Pick<ReadonlySet<string>, 'has'>
): boolean {
  return (
    commandTurnItemIds.has(item.itemId) ||
    isStructuredAgentSessionCommandRow(item, commandTurnItemIds) ||
    (item.body.kind === 'message' && item.body.role === 'user' && item.turnScope?.kind === 'turn')
  )
}

/** Skip accepted/unanswered sends and nonfailures (withdrawal/restart/close); null when no request has a verdict. */
export function latestStructuredAgentSessionRequest(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[],
  /** With an indexed body read, only the turns this scan reaches are checked, not all history. */
  bodyOf?: AgentJournalBodyLookup
): StructuredAgentSessionLatestRequest | null {
  const rejected = rejectedSubmissionsByItem(submissions)
  const commandTurns = commandTurnsOf(items, bodyOf)
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    const request =
      item &&
      structuredAgentSessionRequestFromItem(
        item,
        rejected.get(item.itemId),
        (turnItemId) => steeredInto(submissions, turnItemId),
        commandTurns
      )
    if (request !== undefined) {
      return request
    }
  }
  return null
}

/** Undefined skips a candidate; null is the unknown-user barrier that clears the verdict. */
export function structuredAgentSessionRequestFromItem(
  item: AgentJournalRenderItem,
  rejected: AgentJournalSubmission | undefined,
  steered: (turnItemId: string) => boolean,
  commandTurns: Pick<ReadonlySet<string>, 'has'>
): StructuredAgentSessionLatestRequest | null | undefined {
  if (!isRootAgentJournalItem(item) || isStructuredAgentSessionNonRequestRow(item, commandTurns)) {
    return undefined
  }
  if (
    item.body.kind === 'message' &&
    item.body.role === 'user' &&
    item.turnScope?.kind === 'unknown'
  ) {
    return null
  }
  const turn = readAgentJournalTurn(item.body)
  if (turn) {
    const startedAt = turn.startedAt ?? turn.requestedAt
    return {
      kind: 'turn',
      id: turn.turnId,
      ...(startedAt !== undefined && { startedAt }),
      turnState: turn.state,
      outcome: readAgentJournalTurnOutcome(turn),
      settledAt: turn.state === 'running' ? undefined : turnEndedAt(item, turn),
      ...(turn.userItemId === item.itemId && !steered(item.itemId)
        ? { selfStarted: true as const }
        : {})
    }
  }
  if (
    rejected?.dispatchState === 'rejected' &&
    rejected.answeredInTurn?.via !== 'steer' &&
    classifyDispatchRejection(rejected).verdict === 'failure'
  ) {
    return {
      kind: 'refused-send',
      id: item.itemId,
      turnState: null,
      outcome: 'failure',
      settledAt: rejected.resolvedAt ?? rejected.submittedAt
    }
  }
  return undefined
}

/** A user message steered into a turn the agent started makes it the user's turn too. */
function steeredInto(submissions: readonly AgentJournalSubmission[], turnItemId: string): boolean {
  return submissions.some(
    ({ answeredInTurn }) =>
      answeredInTurn?.via === 'steer' && answeredInTurn.turnItemId === turnItemId
  )
}

/** Exclude sends that failed nobody and never became turns; include provider-journaled user rows, even from children/history/old hosts. */
export function hasStructuredAgentSessionRequest(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[],
  currentFence?: number | null
): boolean {
  const sent = new Set(
    submissions.map((submission) => agentJournalSubmissionKey(submission.clientMessageId))
  )
  return (
    items.some(
      (item) =>
        readAgentJournalTurn(item.body) !== null ||
        (item.body.kind === 'message' &&
          (item.body.role === 'assistant' || (item.body.role === 'user' && !sent.has(item.itemId))))
    ) ||
    submissions.some(
      (submission) =>
        submission.dispatchState === 'accepted' ||
        isUnansweredStructuredAgentSessionDispatch(submission, currentFence) ||
        (submission.dispatchState === 'rejected' &&
          classifyDispatchRejection(submission).verdict === 'failure')
    )
  )
}

function rejectedSubmissionsByItem(
  submissions: readonly AgentJournalSubmission[]
): Map<string, AgentJournalSubmission> {
  const rejected = new Map<string, AgentJournalSubmission>()
  for (const submission of submissions) {
    if (submission.dispatchState === 'rejected') {
      rejected.set(agentJournalSubmissionKey(submission.clientMessageId), submission)
    }
  }
  return rejected
}

/** Recovery dates its own settle; older provider ends without clocks use their turn publication. */
function turnEndedAt(
  item: AgentJournalRenderItem,
  turn: AgentJournalTurnLifecycle
): number | undefined {
  return item.recoveredAt ?? turn.completedAt ?? item.observedAt
}

function messageProse(blocks: readonly NativeChatBlock[]): string {
  return blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
}

/** Root user prompts only; child prompts share this journal but must not become the session preview. */
export function latestStructuredAgentSessionPrompt(
  items: readonly AgentJournalRenderItem[]
): string {
  const item = latestStructuredAgentSessionUserItem(items)
  const body = item?.body
  if (!item || body?.kind !== 'message') {
    return ''
  }
  // Orca's kickoff to a new bot is not the owner's words; a hand-over's goal is.
  if (body.origin === 'bot-created') {
    return BOT_CREATED_STATUS_LABEL
  }
  const agyUser = antigravityUserDisplayText(item)
  return agyUser !== undefined
    ? (agyUser ?? '')
    : (tookOverPrompt(body) ??
        messageProse(claudeSavedPromptBlocks(item) ?? connectorMessageShownBlocks(body)))
}

export function latestStructuredAgentSessionUserItem(
  items: readonly AgentJournalRenderItem[]
): AgentJournalRenderItem | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    if (
      item?.body.kind === 'message' &&
      item.body.role === 'user' &&
      isRootAgentJournalItem(item) &&
      !isStructuredAgentSessionCommandEntry(item.body) &&
      antigravityUserDisplayText(item) !== null
    ) {
      return item
    }
  }
  return null
}

/** Why the latest request failed, typed: its refused send's rejection, or its turn's failure row. */
export function latestStructuredAgentSessionFailure(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[]
): AgentSessionFailureFact | undefined {
  const request = latestStructuredAgentSessionRequest(items, submissions)
  if (request?.kind === 'refused-send') {
    const submission = submissions.find(
      (entry) =>
        entry.dispatchState === 'rejected' &&
        agentJournalSubmissionKey(entry.clientMessageId) === request.id
    )
    return readAgentSessionFailureFact(submission?.rejection)
  }
  const commandTurns = structuredAgentSessionCommandTurnItemIds(items)
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    const body = item?.body
    if (
      !item ||
      !isRootAgentJournalItem(item) ||
      isStructuredAgentSessionCommandRow(item, commandTurns)
    ) {
      continue
    }
    if (body?.kind === 'message' && body.role === 'user') {
      return undefined
    }
    // A retry in progress is not why the turn ended.
    if (body?.kind === 'status' && body.failure && body.failure.kind !== 'providerRetrying') {
      return readAgentSessionFailureFact(body.failure)
    }
  }
  return undefined
}

function latestRootAssistantRow(
  items: readonly AgentJournalRenderItem[],
  commandTurns: Pick<ReadonlySet<string>, 'has'>
): { item: AgentJournalRenderItem; prose: string } | null {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    const body = item?.body
    if (!isRootAgentJournalItem(item) || isStructuredAgentSessionCommandRow(item, commandTurns)) {
      continue
    }
    if (body?.kind === 'message' && body.role === 'user') {
      return null
    }
    const prose = rootAssistantProse(item)
    if (prose.trim()) {
      return { item, prose }
    }
  }
  return null
}

/** Newest root-agent prose in the latest user turn; skip child/tool-only output and clear at the user boundary. */
export function latestStructuredAgentSessionAssistantMessage(
  items: readonly AgentJournalRenderItem[],
  bodyOf?: AgentJournalBodyLookup
): string {
  return latestRootAssistantRow(items, commandTurnsOf(items, bodyOf))?.prose ?? ''
}

/** What a preview shows: the latest answer, or after a bot's quiet one, its newest answer that said something. */
export function latestStructuredAgentSessionReportedMessage(
  items: readonly AgentJournalRenderItem[],
  bodyOf: AgentJournalBodyLookup | undefined,
  /** Only a bot's quiet marker is no answer; any other agent's is its words. */
  botSession: boolean
): string {
  const commandTurns = commandTurnsOf(items, bodyOf)
  const latest = latestRootAssistantRow(items, commandTurns)
  if (!botSession || !latest) {
    return latest?.prose ?? ''
  }
  if (!isQuietAssistantRow(latest.item, latest.prose)) {
    return stripQuietBotMarker(latest.prose)
  }
  /** Each turn's end, met walking back. */
  const turnEnds = new Map<string, number>()
  let quietTurn: string | undefined
  let judged: string | undefined
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]
    if (!item || isStructuredAgentSessionCommandRow(item, commandTurns)) {
      continue
    }
    const turn = item.turnScope?.kind === 'turn' ? item.turnScope.turnItemId : undefined
    if (turn !== undefined && !turnEnds.has(turn)) {
      turnEnds.set(turn, index + 1)
    }
    const prose = rootAssistantProse(item)
    if (!prose.trim()) {
      continue
    }
    if (isQuietAssistantRow(item, prose)) {
      quietTurn = turn
    } else if (turn === undefined || turn !== quietTurn) {
      return stripQuietBotMarker(prose)
    } else if (turn !== judged) {
      // A quiet turn holds an answer only where the chat's reply rule finds one.
      judged = turn
      const answer = structuredAgentSessionTurnLatestAnswer(items, turn, turnEnds.get(turn)!)
      if (answer) {
        return answer
      }
    }
  }
  return ''
}

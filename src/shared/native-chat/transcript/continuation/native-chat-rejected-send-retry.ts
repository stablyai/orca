// Retry of a message whose agent never started: clients offer it from the loaded tail, and the host
// proves the same rule again before it sends.
import { startFailureOffersRetry } from '../../../agent-session/failures/agent-session-start-notice-words'
import { readWholeAgentSessionFailureFact } from '../../../agent-session/failures/agent-session-failure'
import {
  parseAgentSessionWriteFailure,
  type AgentSessionWriteFailure
} from '../../../agent-session/failures/agent-session-write-failure'
import type { AgentSessionWireRefusal } from '../../../agent-session/failures/agent-session-wire-refusals'
import { isStructuredAgentSessionStartFailureRow } from '../../../agent-session/failures/structured-agent-session-start-failure-row-key'
import { isAgentSessionContextClear } from '../../../agent-session/conversation-context/agent-session-context-clear'
import { isRootAgentJournalItem } from '../../../agent-session/journal/agent-session-journal-producer'
import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../../../agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../agent-session/journal/agent-session-journal-types'
import { isCrossProviderHarnessSwitchStatus } from '../../../agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { readAgentJournalTurn } from '../../../agent-session/lifecycle/records/agent-session-turn-record'
import { agentSubmissionNeverHandedOver } from '../../../agent-session/requests/agent-did-not-start'
import { agentJournalSubmissionReturnedToCard } from '../../../agent-session/requests/agent-session-queued-submission'
import type { NativeChatMessage, NativeChatTextBlock } from '../../native-chat-types'
import { matchesRestartStartFailure } from './native-chat-orca-stop-cut'

export type RetryRejectedSendResult = {
  sessionId: string
  /** `pending`: the host took the message; `superseded`: the chat moved on and nothing was sent. */
  outcome: 'pending' | 'superseded' | 'refused'
  refusal?: AgentSessionWireRefusal
}

/** A person's own message that provably never reached its agent and that no queued card took back. */
export function isRetryableRejectedSend(
  send: AgentJournalSubmission,
  body: AgentJournalItemBody | null | undefined
): body is AgentJournalMessageItem {
  const failure = readWholeAgentSessionFailureFact(send.rejection)
  return (
    send.origin === 'client' &&
    (send.source === undefined || send.source.kind === 'user') &&
    !agentJournalSubmissionReturnedToCard(send) &&
    agentSubmissionNeverHandedOver(send) &&
    failure !== undefined &&
    startFailureOffersRetry(failure) &&
    body?.kind === 'message' &&
    body.role === 'user' &&
    !body.command &&
    !body.from &&
    !body.origin
  )
}

/** The item key of the send a failed start's row names; one keyed by its agent's run names none. */
export function startFailureRowSendKey(rowId: string): string | undefined {
  const identity = parseAgentJournalItemKey(rowId)
  const { clientMessageId = '' } = identity?.provider === 'orca' ? identity : {}
  const named = clientMessageId.startsWith('start-failure:')
    ? clientMessageId.slice('start-failure:'.length)
    : undefined
  return named && agentJournalSubmissionKey(named)
}

/** Start-failure rows answering these sends, each with its send: the one a row names, else the one it
 *  follows before the next send. The resend's own outcome replaces them, as its copy replaces the send. */
export function startFailureRowsAfter(
  items: readonly AgentJournalRenderItem[],
  sends: ReadonlySet<string>,
  submissions: ReadonlyMap<string, AgentJournalSubmission>,
  /** Filled with each send's row, or null where several answer it. */
  only?: Map<string, AgentJournalRenderItem | null>
): Map<string, string> {
  const rows = new Map<string, string>()
  let answered: string | undefined
  for (const item of items) {
    if (item.body.kind === 'message' && item.body.role === 'user' && isRootAgentJournalItem(item)) {
      answered = sends.has(item.itemId) ? item.itemId : undefined
    } else if (isStructuredAgentSessionStartFailureRow(item.itemId)) {
      // A replacement's failed start is saved just before the rejection its message moves to.
      const named = startFailureRowSendKey(item.itemId)
      const send = named !== undefined && submissions.has(named) ? named : answered
      if (send !== undefined && sends.has(send)) {
        rows.set(item.itemId, send)
        only?.set(send, only.has(send) ? null : item)
      }
    }
  }
  return rows
}

/** A drawn-only mark on an unsent message and on the one failed start's row that alone answers it:
 *  that row's words. Never stored. */
export function unsentCardOf(message: NativeChatMessage): NativeChatTextBlock | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the projection writes this mark.
  return 'unsentCard' in message ? (message.unsentCard as NativeChatTextBlock) : undefined
}

/** Unsent sends whose one failed start's row alone answers them, each with that row's words. A row
 *  keyed to another send, or with other facts, leaves both without a claim. */
export function soleUnsentCards(
  rows: ReadonlyMap<string, AgentJournalRenderItem | null>,
  submissions: ReadonlyMap<string, AgentJournalSubmission>
): Map<string, { unsentCard: NativeChatTextBlock }> {
  const cards = new Map<string, { unsentCard: NativeChatTextBlock }>()
  for (const [key, row] of rows) {
    const send = submissions.get(key)
    if (
      send &&
      row?.body.kind === 'status' &&
      matchesRestartStartFailure(row, row.body, '', send, submissions)
    ) {
      const { text, failure } = row.body
      cards.set(key, { unsentCard: { type: 'text', text, ...(failure ? { failure } : {}) } })
    }
  }
  return cards
}

/** The chat's newest message, when its one failed start's card may offer Retry. Reads the newest send
 *  first, so any other chat costs no scan, then only the rows from that send's turnless end. */
export function latestRejectedSendRetry(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalSubmission[]
): { clientMessageId: string; cardId: string } | null {
  const send = submissions.at(-1)
  if (send?.dispatchState !== 'rejected' || send.origin !== 'client') {
    return null
  }
  const sendKey = agentJournalSubmissionKey(send.clientMessageId)
  let card: AgentJournalRenderItem | undefined
  let saved: AgentJournalRenderItem | undefined
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!
    const { body } = item
    if (item.itemId === sendKey) {
      saved = item
    } else if (isStructuredAgentSessionStartFailureRow(item.itemId)) {
      // Before the message, only a row that names it is its own.
      if (saved && startFailureRowSendKey(item.itemId) !== sendKey) {
        return null
      }
      if (card) {
        return null
      }
      card = item
    } else if (
      isRootAgentJournalItem(item) &&
      ((body.kind === 'message' && body.role === 'user') ||
        readAgentJournalTurn(body) ||
        isAgentSessionContextClear(body) ||
        isCrossProviderHarnessSwitchStatus(body))
    ) {
      return null
    }
    if (saved && card) {
      break
    }
  }
  const submissionsById = new Map(
    saved && card ? submissions.map((s) => [agentJournalSubmissionKey(s.clientMessageId), s]) : []
  )
  return card?.body.kind === 'status' &&
    isRetryableRejectedSend(send, saved?.body) &&
    // The row is the thread's, so it belongs to no turn; its key and facts name the send.
    matchesRestartStartFailure(card, card.body, '', send, submissionsById)
    ? { clientMessageId: send.clientMessageId, cardId: card.itemId }
    : null
}

/** Null once the host has the message, `superseded` where it sent nothing as the chat moved on; else
 *  why it was not sent, or that nobody knows. */
export function rejectedSendRetryFailure(
  answer: Promise<Pick<RetryRejectedSendResult, 'outcome' | 'refusal'>>
): Promise<AgentSessionWriteFailure | 'superseded' | null> {
  return answer.then(
    ({ outcome, refusal }) =>
      outcome !== 'refused'
        ? outcome === 'superseded'
          ? outcome
          : null
        : ((refusal &&
            parseAgentSessionWriteFailure({
              kind: 'refused',
              code: refusal.code,
              details: refusal.details
            })) ?? { kind: 'failed' }),
    () => ({ kind: 'unconfirmed' })
  )
}

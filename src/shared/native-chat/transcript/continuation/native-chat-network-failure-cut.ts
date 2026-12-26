// A turn the agent ended because it could not reach its API (no internet, DNS down).
// Derived from journal rows on each read, like the usage-limit cut; never stored.

import type { AgentSessionLatestTurn } from '../../../agent-session/agent-session-wire'
import { readAgentJournalTurn } from '../../../agent-session/lifecycle/records/agent-session-turn-record'
import { isRootAgentJournalItem } from '../../../agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../../agent-session/journal/agent-session-journal-types'
import type { AgentJournalCardSubmission } from '../../../agent-session/requests/agent-session-queued-submission'
import { findInNativeChatTurn, latestNativeChatTurnSinceRequest } from './native-chat-orca-stop-cut'

/** What the agent is sent when a turn a lost connection ended is continued. */
export const NATIVE_CHAT_NETWORK_CONTINUE_MESSAGE =
  'Continue where you left off. The connection to the API dropped and is back now.'

/** How long after the turn ended Orca still continues it by itself; older cuts stay manual. */
export const NATIVE_CHAT_NETWORK_CONTINUE_MAX_AGE_MS = 24 * 60 * 60 * 1000

// Error codes and phrases agent CLIs print when the request never reached the API.
const NETWORK_FAILURE_PATTERN =
  /\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ENETDOWN|UND_ERR_CONNECT_TIMEOUT)\b|can't reach the api server|cannot reach the api server|unable to connect to api|connection error|fetch failed|socket hang up|network is unreachable|getaddrinfo|went to sleep mid-response|connection closed mid-response/i

/** True when an agent's error text says the API could not be reached at all. */
export function isAgentNetworkFailureText(text: string): boolean {
  return NETWORK_FAILURE_PATTERN.test(text)
}

/** The row's id, when it is a root error row that says the API could not be reached. */
export function nativeChatNetworkFailureOfRow(item: AgentJournalRenderItem): string | null {
  if (!isRootAgentJournalItem(item) || item.body.kind !== 'status') {
    return null
  }
  const { body } = item
  if (body.tone !== 'error' || body.orcaStop !== undefined || body.failure !== undefined) {
    return null
  }
  return isAgentNetworkFailureText(body.text) ? item.itemId : null
}

export type NativeChatNetworkFailureCut = {
  turnItemId: string
  /** The error row, so the transcript puts Continue on it. */
  rowItemId: string
  turnEndedAt?: number
}

/** The latest root turn, when a lost connection ended it and nothing was sent since. */
export function latestNativeChatNetworkFailureCut(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalCardSubmission[],
  latestTurn?: AgentSessionLatestTurn | null
): NativeChatNetworkFailureCut | null {
  const latest = latestNativeChatTurnSinceRequest(items, submissions, undefined, undefined, {
    latestTurn
  })
  if (!latest || latest.verdict !== 'failure') {
    return null
  }
  const rowItemId = findInNativeChatTurn(
    items,
    latest.turnItem.itemId,
    nativeChatNetworkFailureOfRow
  )
  if (rowItemId === null) {
    return null
  }
  const turn = readAgentJournalTurn(latest.turnItem.body)
  return {
    turnItemId: latest.turnItem.itemId,
    rowItemId,
    turnEndedAt: turn?.completedAt ?? latest.turnItem.recoveredAt
  }
}

/** Whether Orca may still continue this cut by itself. */
export function isNativeChatNetworkCutAutoContinuable(
  cut: NativeChatNetworkFailureCut,
  now: number
): boolean {
  return (
    cut.turnEndedAt === undefined ||
    now - cut.turnEndedAt <= NATIVE_CHAT_NETWORK_CONTINUE_MAX_AGE_MS
  )
}

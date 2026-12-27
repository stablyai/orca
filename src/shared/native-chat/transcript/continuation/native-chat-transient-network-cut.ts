import { isRootAgentJournalItem } from '../../../agent-session/journal/agent-session-journal-producer'
import { ANTIGRAVITY_PREDICTION_PERMISSION_DENIED_FRAME_KIND } from '../../../agent-session/failures/agent-session-failure'
import type {
  AgentJournalRenderItem,
  AgentJournalStatusItem
} from '../../../agent-session/journal/agent-session-journal-types'
import type { AgentSessionLatestTurn } from '../../../agent-session/agent-session-wire'
import { readAgentJournalTurn } from '../../../agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentJournalCardSubmission } from '../../../agent-session/requests/agent-session-queued-submission'
import { readProviderFramePayload } from '../../../agent-session/requests/provider-frame-readable-text'
import { asPlainRecord } from '../../../validation/plain-record'
import { latestNativeChatTurnSinceRequest } from './native-chat-orca-stop-cut'

export const NATIVE_CHAT_TRANSIENT_NETWORK_CONTINUE_MESSAGE =
  'A network interruption appears to have ended your last turn. Continue where you left off with the same models, including for subagents.'

export const NATIVE_CHAT_TRANSIENT_NETWORK_MAX_AGE_MS = 24 * 60 * 60 * 1000

const transport =
  /\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|ENETDOWN|UND_ERR_CONNECT_TIMEOUT|EPIPE|socket hang up|network is unreachable|getaddrinfo|connection reset by peer|TLS handshake timeout|proxyconnect tcp|connection closed mid-response)\b/i
const diagnostic =
  /\b(?:can['’]t reach the api server|cannot reach the api server|unable to connect to (?:the )?api|connection error|fetch failed|went to sleep mid-response|there was a network issue connecting to the server|stream idle timeout|context deadline exceeded|operation timed out|DEADLINE_EXCEEDED|failed to construct executor: plan model not specified|Antigravity lost track of its models)\b|\bUNAVAILABLE \(code 14\)/i

const MAX_DIAGNOSTIC_CHARS = 16 * 1024
// A refused request can quote a tool's transport error. Port :443 and proxy 407 are not such refusals.
const refusal =
  /\b(?:400|401|403|404|422|429|quota|usage limit|rate limit|not signed in|invalid[ _]request(?:_error)?|invalid[ _]argument|permission[ _]denied|unauthenticated|unauthorized|forbidden|cancelled|canceled)\b|(?<!:)\b4(?!07)\d\d\b/i

function terminalFrameText(frame: AgentJournalStatusItem['providerFrame']): string {
  if (!frame) {
    return ''
  }
  if (frame.kind === 'failure-notice') {
    return frame.payload.head
  }
  if (
    frame.provider === 'claude' &&
    (frame.kind === 'message:result' || frame.kind.startsWith('message:result:'))
  ) {
    // Claude can report an API refusal separately from the tool error shown in the result.
    if (frame.payload.truncated) {
      return /"(?:api_error_status|apiErrorStatus)":"?(4\d\d)\b/.exec(frame.payload.head)?.[1] ?? ''
    }
    const payload = asPlainRecord(readProviderFramePayload(frame))
    return [payload?.api_error_status, payload?.apiErrorStatus]
      .filter(
        (status) =>
          typeof status === 'number' || (typeof status === 'string' && /^4\d\d$/.test(status))
      )
      .join('\n')
  }
  if (
    frame.provider !== 'codex' ||
    (frame.kind !== 'notification:error' && frame.kind !== 'notification:turn/completed')
  ) {
    return ''
  }
  // A completed turn can also contain tool output describing unrelated network failures.
  const payload = asPlainRecord(readProviderFramePayload(frame))
  const scope = frame.kind === 'notification:error' ? payload : asPlainRecord(payload?.turn)
  const error = asPlainRecord(scope?.error)
  const info = asPlainRecord(error?.codexErrorInfo)
  // The clipped JSON reader retains messages only. A refusal can precede the clipped details.
  const status = frame.payload.truncated
    ? /"httpStatusCode":(4\d\d)\b/.exec(frame.payload.head)?.[1]
    : info && asPlainRecord(Object.values(info)[0])?.httpStatusCode
  return [error?.message, error?.additionalDetails, status]
    .filter((field) => typeof field === 'string' || typeof field === 'number')
    .join('\n')
}

function matchesNetworkFailure(parts: string[], authUnreachable = false): boolean {
  return (
    parts.every((part) => part.length <= MAX_DIAGNOSTIC_CHARS && !refusal.test(part)) &&
    (authUnreachable || parts.some((part) => transport.test(part) || diagnostic.test(part)))
  )
}

export function isTransientNetworkFailureText(text: string): boolean {
  return matchesNetworkFailure([text])
}

export function isTransientNetworkFailureRow(item: AgentJournalRenderItem): boolean {
  const { body } = item
  if (!isRootAgentJournalItem(item) || body.kind !== 'status' || body.orcaStop !== undefined) {
    return false
  }
  const kind = body.failure?.kind
  if (
    kind === undefined
      ? body.tone !== 'error'
      : kind !== 'antigravityAuthUnreachable' &&
        kind !== 'providerUnavailable' &&
        kind !== 'providerResponseFailed' &&
        kind !== 'providerExited'
  ) {
    return false
  }
  if (!body.failure && !body.providerFrame) {
    return isTransientNetworkFailureText(body.text)
  }
  if (
    body.providerFrame?.kind === ANTIGRAVITY_PREDICTION_PERMISSION_DENIED_FRAME_KIND ||
    (body.providerFrame?.payload.head.length ?? 0) > MAX_DIAGNOSTIC_CHARS
  ) {
    return false
  }
  const parts = [body.text, body.failure?.detail?.text ?? '', terminalFrameText(body.providerFrame)]
  return matchesNetworkFailure(parts, kind === 'antigravityAuthUnreachable')
}

export type TransientNetworkCut = { turnItemId: string; turnEndedAt: number }

export function latestNativeChatTransientNetworkCut(
  items: readonly AgentJournalRenderItem[],
  submissions: readonly AgentJournalCardSubmission[],
  latestTurn?: AgentSessionLatestTurn | null,
  now = Date.now()
): TransientNetworkCut | null {
  const latest = latestNativeChatTurnSinceRequest(items, submissions, undefined, undefined, {
    latestTurn
  })
  if (latest?.verdict !== 'failure') {
    return null
  }
  const { itemId: turnItemId, body, recoveredAt } = latest.turnItem
  const turnEndedAt = readAgentJournalTurn(body)?.completedAt ?? recoveredAt
  if (
    turnEndedAt === undefined ||
    !Number.isFinite(turnEndedAt) ||
    now - turnEndedAt > NATIVE_CHAT_TRANSIENT_NETWORK_MAX_AGE_MS
  ) {
    return null
  }
  // Only the terminal diagnostic counts: a provider can recover from an earlier transport error.
  const error = items.findLast(
    (item) =>
      item.turnScope?.kind === 'turn' &&
      item.turnScope.turnItemId === turnItemId &&
      isRootAgentJournalItem(item) &&
      item.body.kind === 'status' &&
      (item.body.orcaStop !== undefined ||
        item.body.tone === 'error' ||
        item.body.failure !== undefined)
  )
  return error && isTransientNetworkFailureRow(error) ? { turnItemId, turnEndedAt } : null
}

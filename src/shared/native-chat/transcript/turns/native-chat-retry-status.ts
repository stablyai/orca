import type { AgentSessionTurnRetryActivity } from '../../../agent-session/agent-session-wire'
import { formatNativeChatDuration } from './native-chat-duration'

export const NATIVE_CHAT_RETRY_STATUS_COPY = {
  rateLimitedRetryingInAttempts:
    'Rate limited · retrying in {{duration}} ({{attempt}}/{{maxAttempts}})',
  rateLimitedRetryingIn: 'Rate limited · retrying in {{duration}}',
  rateLimitedRetryingAttempts: 'Rate limited · retrying ({{attempt}}/{{maxAttempts}})',
  rateLimitedRetrying: 'Rate limited · retrying',
  serverBusyRetryingInAttempts:
    'Server busy · retrying in {{duration}} ({{attempt}}/{{maxAttempts}})',
  serverBusyRetryingIn: 'Server busy · retrying in {{duration}}',
  serverBusyRetryingAttempts: 'Server busy · retrying ({{attempt}}/{{maxAttempts}})',
  serverBusyRetrying: 'Server busy · retrying',
  connectionProblemRetryingInAttempts:
    'Connection problem · retrying in {{duration}} ({{attempt}}/{{maxAttempts}})',
  connectionProblemRetryingIn: 'Connection problem · retrying in {{duration}}',
  connectionProblemRetryingAttempts: 'Connection problem · retrying ({{attempt}}/{{maxAttempts}})',
  connectionProblemRetrying: 'Connection problem · retrying',
  temporaryErrorRetryingInAttempts:
    'Temporary error · retrying in {{duration}} ({{attempt}}/{{maxAttempts}})',
  temporaryErrorRetryingIn: 'Temporary error · retrying in {{duration}}',
  temporaryErrorRetryingAttempts: 'Temporary error · retrying ({{attempt}}/{{maxAttempts}})',
  temporaryErrorRetrying: 'Temporary error · retrying',
  temporaryErrorWithHttpStatusRetryingInAttempts:
    'Temporary error · retrying in {{duration}} ({{attempt}}/{{maxAttempts}}) (HTTP {{httpStatus}})',
  temporaryErrorWithHttpStatusRetryingIn:
    'Temporary error · retrying in {{duration}} (HTTP {{httpStatus}})',
  temporaryErrorWithHttpStatusRetryingAttempts:
    'Temporary error · retrying ({{attempt}}/{{maxAttempts}}) (HTTP {{httpStatus}})',
  temporaryErrorWithHttpStatusRetrying: 'Temporary error · retrying (HTTP {{httpStatus}})',
  agentBusyRetryingInAttempts:
    'Waiting for current turn · retrying in {{duration}} ({{attempt}}/{{maxAttempts}})',
  agentBusyRetryingIn: 'Waiting for current turn · retrying in {{duration}}',
  agentBusyRetryingAttempts: 'Waiting for current turn · retrying ({{attempt}}/{{maxAttempts}})',
  agentBusyRetrying: 'Waiting for current turn · retrying'
} as const

const RETRY_COPY_PREFIX = {
  rate_limited: 'rateLimited',
  server_error: 'serverBusy',
  connection_error: 'connectionProblem',
  temporary_error: 'temporaryError',
  agent_busy: 'agentBusy'
} as const

export type NativeChatRetryCopyKey = keyof typeof NATIVE_CHAT_RETRY_STATUS_COPY

export function remainingNativeChatRetrySeconds(retryAt: number | undefined, now: number): number {
  if (retryAt === undefined || !Number.isFinite(retryAt)) {
    return 0
  }
  return Math.max(0, Math.ceil((retryAt - now) / 1000))
}

export function describeNativeChatRetryStatus(
  retry: AgentSessionTurnRetryActivity,
  remainingSeconds: number,
  formatDuration: (seconds: number) => string = formatNativeChatDuration
): {
  key: NativeChatRetryCopyKey
  params: { duration?: string; attempt?: number; maxAttempts?: number; httpStatus?: number }
} {
  const { attempt, maxAttempts, httpStatus } = retry
  const hasCountdown = remainingSeconds > 0
  const hasAttempts =
    typeof attempt === 'number' &&
    typeof maxAttempts === 'number' &&
    attempt > 0 &&
    maxAttempts >= attempt
  const hasHttpStatus = retry.kind === 'temporary_error' && httpStatus !== undefined
  const prefix = hasHttpStatus
    ? 'temporaryErrorWithHttpStatus'
    : (RETRY_COPY_PREFIX[retry.kind] ?? 'serverBusy')
  const suffix = hasCountdown
    ? hasAttempts
      ? 'RetryingInAttempts'
      : 'RetryingIn'
    : hasAttempts
      ? 'RetryingAttempts'
      : 'Retrying'
  return {
    key: `${prefix}${suffix}`,
    params: {
      ...(hasCountdown ? { duration: formatDuration(remainingSeconds) } : {}),
      ...(hasAttempts ? { attempt, maxAttempts } : {}),
      ...(hasHttpStatus ? { httpStatus } : {})
    }
  }
}

export function formatNativeChatRetryLabel(retry: AgentSessionTurnRetryActivity): string {
  const { key, params } = describeNativeChatRetryStatus(retry, 0)
  let text: string = NATIVE_CHAT_RETRY_STATUS_COPY[key]
  for (const [name, value] of Object.entries(params)) {
    text = text.replaceAll(`{{${name}}}`, String(value))
  }
  if (typeof retry.attempt === 'number' && retry.attempt > 0 && retry.maxAttempts === undefined) {
    return `${text} (#${retry.attempt})`
  }
  return text
}

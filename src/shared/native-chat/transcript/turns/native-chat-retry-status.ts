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
  temporaryErrorStatusRetryingInAttempts:
    'Temporary error · retrying in {{duration}} (HTTP {{status}}, {{attempt}}/{{maxAttempts}})',
  temporaryErrorStatusRetryingIn: 'Temporary error · retrying in {{duration}} (HTTP {{status}})',
  temporaryErrorStatusRetryingAttempts:
    'Temporary error · retrying (HTTP {{status}}, {{attempt}}/{{maxAttempts}})',
  temporaryErrorStatusRetrying: 'Temporary error · retrying (HTTP {{status}})',
  temporaryErrorRetryingInAttempts:
    'Temporary error · retrying in {{duration}} ({{attempt}}/{{maxAttempts}})',
  temporaryErrorRetryingIn: 'Temporary error · retrying in {{duration}}',
  temporaryErrorRetryingAttempts: 'Temporary error · retrying ({{attempt}}/{{maxAttempts}})',
  temporaryErrorRetrying: 'Temporary error · retrying'
} as const

export type NativeChatRetryCopyKey = keyof typeof NATIVE_CHAT_RETRY_STATUS_COPY

const RETRY_COPY_KEYS = {
  rateLimited: [
    'rateLimitedRetryingInAttempts',
    'rateLimitedRetryingIn',
    'rateLimitedRetryingAttempts',
    'rateLimitedRetrying'
  ],
  serverBusy: [
    'serverBusyRetryingInAttempts',
    'serverBusyRetryingIn',
    'serverBusyRetryingAttempts',
    'serverBusyRetrying'
  ],
  connectionProblem: [
    'connectionProblemRetryingInAttempts',
    'connectionProblemRetryingIn',
    'connectionProblemRetryingAttempts',
    'connectionProblemRetrying'
  ],
  temporaryErrorStatus: [
    'temporaryErrorStatusRetryingInAttempts',
    'temporaryErrorStatusRetryingIn',
    'temporaryErrorStatusRetryingAttempts',
    'temporaryErrorStatusRetrying'
  ],
  temporaryError: [
    'temporaryErrorRetryingInAttempts',
    'temporaryErrorRetryingIn',
    'temporaryErrorRetryingAttempts',
    'temporaryErrorRetrying'
  ]
} satisfies Record<
  string,
  readonly [
    NativeChatRetryCopyKey,
    NativeChatRetryCopyKey,
    NativeChatRetryCopyKey,
    NativeChatRetryCopyKey
  ]
>

export function remainingNativeChatRetrySeconds(retryAt: number | undefined, now: number): number {
  if (retryAt === undefined || !Number.isFinite(retryAt)) {
    return 0
  }
  return Math.max(0, Math.ceil((retryAt - now) / 1000))
}

export function describeNativeChatRetryStatus(
  retry: AgentSessionTurnRetryActivity,
  remainingSeconds: number
): {
  key: NativeChatRetryCopyKey
  duration?: string
  attempt?: number
  maxAttempts?: number
  status?: number
} {
  const hasCountdown = remainingSeconds > 0
  const hasAttempts =
    typeof retry.attempt === 'number' &&
    typeof retry.maxAttempts === 'number' &&
    retry.attempt > 0 &&
    retry.maxAttempts >= retry.attempt
  const status =
    typeof retry.httpStatus === 'number' &&
    Number.isInteger(retry.httpStatus) &&
    retry.httpStatus >= 100 &&
    retry.httpStatus <= 599
      ? retry.httpStatus
      : undefined
  const family =
    retry.kind === 'rate_limited'
      ? 'rateLimited'
      : retry.kind === 'server_busy'
        ? 'serverBusy'
        : retry.kind === 'connection_error'
          ? 'connectionProblem'
          : status !== undefined
            ? 'temporaryErrorStatus'
            : 'temporaryError'
  const variantIndex = hasCountdown ? (hasAttempts ? 0 : 1) : hasAttempts ? 2 : 3
  const key = RETRY_COPY_KEYS[family][variantIndex]
  return {
    key,
    ...(hasCountdown ? { duration: formatNativeChatDuration(remainingSeconds) } : {}),
    ...(hasAttempts ? { attempt: retry.attempt, maxAttempts: retry.maxAttempts } : {}),
    ...(family === 'temporaryErrorStatus' && status !== undefined ? { status } : {})
  }
}

export function formatNativeChatRetryLabel(retry: AgentSessionTurnRetryActivity): string {
  const described = describeNativeChatRetryStatus(retry, 0)
  let text: string = NATIVE_CHAT_RETRY_STATUS_COPY[described.key]
  if (described.status !== undefined) {
    text = text.replaceAll('{{status}}', String(described.status))
  }
  if (described.attempt !== undefined && described.maxAttempts !== undefined) {
    text = text
      .replaceAll('{{attempt}}', String(described.attempt))
      .replaceAll('{{maxAttempts}}', String(described.maxAttempts))
  }
  return text
}

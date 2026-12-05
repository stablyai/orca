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
  serverBusyRetrying: 'Server busy · retrying'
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
  remainingSeconds: number
): {
  key: NativeChatRetryCopyKey
  duration?: string
  attempt?: number
  maxAttempts?: number
} {
  const hasCountdown = remainingSeconds > 0
  const hasAttempts =
    typeof retry.attempt === 'number' &&
    typeof retry.maxAttempts === 'number' &&
    retry.attempt > 0 &&
    retry.maxAttempts >= retry.attempt
  const rateLimited = retry.kind === 'rate_limited'
  const key: NativeChatRetryCopyKey = rateLimited
    ? hasCountdown
      ? hasAttempts
        ? 'rateLimitedRetryingInAttempts'
        : 'rateLimitedRetryingIn'
      : hasAttempts
        ? 'rateLimitedRetryingAttempts'
        : 'rateLimitedRetrying'
    : hasCountdown
      ? hasAttempts
        ? 'serverBusyRetryingInAttempts'
        : 'serverBusyRetryingIn'
      : hasAttempts
        ? 'serverBusyRetryingAttempts'
        : 'serverBusyRetrying'
  return {
    key,
    ...(hasCountdown ? { duration: formatNativeChatDuration(remainingSeconds) } : {}),
    ...(hasAttempts ? { attempt: retry.attempt, maxAttempts: retry.maxAttempts } : {})
  }
}

export function formatNativeChatRetryLabel(
  retry: AgentSessionTurnRetryActivity,
  now?: number
): string {
  const remainingSeconds =
    now === undefined ? 0 : remainingNativeChatRetrySeconds(retry.retryAt, now)
  const described = describeNativeChatRetryStatus(retry, remainingSeconds)
  let text: string = NATIVE_CHAT_RETRY_STATUS_COPY[described.key]
  if (described.duration !== undefined) {
    text = text.replaceAll('{{duration}}', described.duration)
  }
  if (described.attempt !== undefined && described.maxAttempts !== undefined) {
    text = text
      .replaceAll('{{attempt}}', String(described.attempt))
      .replaceAll('{{maxAttempts}}', String(described.maxAttempts))
  }
  return text
}

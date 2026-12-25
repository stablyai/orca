import type {
  AgentSessionFailureFact,
  AgentSessionProviderRetry
} from '../agent-session/failures/agent-session-failure'
import type { RelayFailureReason } from './bot-model-relay'

export type RelayFailureInput = {
  fact?: Pick<AgentSessionFailureFact, 'kind' | 'usageLimit' | 'retry' | 'detail'> | null
  retryTexts?: readonly string[]
  awaitingUser?: boolean
  personStopped?: boolean
  userCancelled?: boolean
}

export type RelayFailureClassification = {
  reason: RelayFailureReason
  resetsAt?: number
  detail?: string
  lostConnection?: true
}

const USAGE_WORDS =
  /usage[ _-]?limit|usageLimitExceeded|quota|RESOURCE_EXHAUSTED|exhausted your (?:quota|capacity)|exceeded your current quota|insufficient (?:quota|balance|credit)|prepaid|credit balance|(?:individual|third-party|weekly) quota|limit reached/i
const RATE_WORDS =
  /\b429\b|rate[ _-]?limit|too many requests|exceeded retry limit|throttl|rateLimitExceeded|rate_limit/i
const AUTH_WORDS =
  /unauthori[sz]ed|authentication|not signed in|sign in|login|invalid[ _-]?(?:api )?key|expired (?:token|session)|invalid_grant|unauthorized_client|\b401\b/i
const UNAVAILABLE_WORDS =
  /stream disconnected|disconnected|connection (?:reset|refused|failed)|econnreset|etimedout|etimeout|enotfound|enotunreach|network|socket hang up|overloaded|server error|(?:http(?:\/\d(?:\.\d)?)?|status(?: code)?|error(?: code)?|code)[:=\s]+5\d{2}\b|\b5(?:00|02|03|04|2[0-9])\s+(?:internal server error|bad gateway|service unavailable|gateway time-?out|error|overloaded)|bad gateway|service unavailable|gateway timeout|temporarily unavailable|transport error|econnrefused|responseTooManyFailedAttempts/i
const EXIT_WORDS =
  /exited|exit code|process terminated|killed|segfault|crash|sigterm|sigkill|sidecar exited|writer stopped/i
const CLI_MISSING_WORDS =
  /no such file|not installed|command not found|enoent|cli not found|cannot run|missing executable|executable missing/i
const RETRY_WORDS = /retry|reconnecting|exceeded retry limit|\b5\/5\b|\d+\/\d+/i

const LOST_CONNECTION_WORDS =
  /dial tcp|connectex|no such host|getaddrinfo|enotfound|eai_again|enetunreach|enotunreach|ehostunreach|etimedout|network is unreachable|fetch failed|error sending request|err_internet_disconnected|err_network_changed/i

/** Quota and rate limits prove the provider answered; other failures may be a network outage. */
export function relayFailureMayBeNetwork({ reason }: RelayFailureClassification): boolean {
  return reason === 'auth' || reason === 'provider_unavailable' || reason === 'provider_exit'
}

/** The failure's own words or typed kind say no connection was made. */
export function relayFailureLostConnection(classification: RelayFailureClassification): boolean {
  return (
    classification.lostConnection === true ||
    (classification.detail !== undefined && LOST_CONNECTION_WORDS.test(classification.detail))
  )
}

function textEvidence(
  fact: RelayFailureInput['fact'],
  retry: AgentSessionProviderRetry | undefined,
  retryTexts: readonly string[] | undefined
): string {
  return [fact?.detail?.text, retry?.error, retry?.cause, ...(retryTexts ?? [])]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .join('\n')
}

function failureDetail(input: RelayFailureInput, text: string): string | undefined {
  const detail = input.fact?.detail?.text?.trim() || text.trim()
  return detail ? detail.slice(0, 200) : undefined
}

function withDetail(
  reason: RelayFailureReason,
  input: RelayFailureInput,
  text: string,
  resetsAt?: number
): RelayFailureClassification {
  const detail = failureDetail(input, text)
  const lostConnection =
    input.fact?.kind === 'antigravityAuthUnreachable' || LOST_CONNECTION_WORDS.test(text)
  return {
    reason,
    ...(resetsAt !== undefined && Number.isFinite(resetsAt) ? { resetsAt } : {}),
    ...(detail ? { detail } : {}),
    ...(lostConnection ? { lostConnection: true as const } : {})
  }
}

/**
 * Only typed provider failures (and retry evidence on terminal failures) may relay.
 * Ordinary tool/code errors, user stops and turns waiting on a person never do.
 */
export function classifyRelayFailure(input: RelayFailureInput): RelayFailureClassification | null {
  if (input.awaitingUser || input.personStopped || input.userCancelled) {
    return null
  }
  const fact = input.fact
  if (!fact?.kind) {
    return null
  }
  const retry = fact.retry
  const text = textEvidence(fact, retry, input.retryTexts)
  // oxlint-disable-next-line typescript/switch-exhaustiveness-check -- SAFETY: the default returns null for every non-relayable failure fact.
  switch (fact.kind) {
    case 'usageLimitReached': {
      const resetsAt = fact.usageLimit?.resetsAt
      return withDetail('usage_limit', input, text, resetsAt)
    }
    case 'notSignedIn':
      return withDetail('auth', input, text)
    // The sign-in service could not be reached; the sign-in itself is not known to be bad.
    case 'antigravityAuthUnreachable':
      return withDetail('provider_unavailable', input, text)
    case 'providerExited':
      return withDetail('provider_exit', input, text)
    case 'providerStartFailed': {
      if (CLI_MISSING_WORDS.test(text)) {
        return null
      }
      return EXIT_WORDS.test(text) || RETRY_WORDS.test(text) || text.length === 0
        ? withDetail('provider_exit', input, text)
        : null
    }
    case 'providerUnavailable': {
      if (USAGE_WORDS.test(text)) {
        return withDetail('usage_limit', input, text)
      }
      if (retry?.status === 429 || RATE_WORDS.test(text)) {
        return withDetail('rate_limited', input, text)
      }
      return withDetail('provider_unavailable', input, text)
    }
    case 'providerResponseFailed': {
      if (USAGE_WORDS.test(text)) {
        return withDetail('usage_limit', input, text)
      }
      if (retry?.status === 401 || AUTH_WORDS.test(text)) {
        return withDetail('auth', input, text)
      }
      if (retry?.status === 429 || RATE_WORDS.test(text)) {
        return withDetail('rate_limited', input, text)
      }
      if (EXIT_WORDS.test(text)) {
        return withDetail('provider_exit', input, text)
      }
      if (
        UNAVAILABLE_WORDS.test(text) ||
        LOST_CONNECTION_WORDS.test(text) ||
        (retry?.status !== undefined && retry.status >= 500) ||
        (RETRY_WORDS.test(text) && retry !== undefined)
      ) {
        return withDetail('provider_unavailable', input, text)
      }
      return null
    }
    case 'startFailed': {
      if (CLI_MISSING_WORDS.test(text) || text.length === 0) {
        return null
      }
      return EXIT_WORDS.test(text) ? withDetail('provider_exit', input, text) : null
    }
    default:
      return null
  }
}

/** A live retry row is evidence, never a reason to switch by itself. */
export function relayRetryStatusIsRateLimited(
  retry: AgentSessionProviderRetry | undefined
): boolean {
  if (!retry) {
    return false
  }
  return retry.status === 429 || retry.error?.toLowerCase().includes('rate') === true
}

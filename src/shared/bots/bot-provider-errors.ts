export const BOT_PROVIDER_ERROR_CODES = [
  'missing_provider_config',
  'incompatible_provider_adapter',
  'missing_credential',
  'remote_credential_missing',
  'host_offline',
  'credential_storage_unavailable',
  'provider_in_use',
  'invalid_base_url',
  'unverified_base_url',
  'redirect_blocked',
  'auth_failed',
  'quota_exceeded',
  'rate_limited',
  'model_unavailable',
  'network_error',
  'protocol_error'
] as const

export type BotProviderErrorCode = (typeof BOT_PROVIDER_ERROR_CODES)[number]

const SECRET_PATTERNS: readonly RegExp[] = [
  /sk-ant-[A-Za-z0-9_-]{8,}/g,
  /sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{12,}/g,
  /(x-api-key\s*[:=]\s*)([^\s"',;]+)/gi,
  /(authorization\s*[:=]\s*bearer\s+)([^\s"',;]+)/gi,
  /(bearer\s+)([A-Za-z0-9._-]{16,})/gi
]

export function redactProviderSecrets(text: string, secrets: readonly string[] = []): string {
  let result = text
  for (const secret of secrets) {
    const trimmed = secret.trim()
    if (trimmed.length > 0) {
      result = result.split(trimmed).join('[REDACTED]')
    }
  }
  for (const pattern of SECRET_PATTERNS) {
    result = result.replace(pattern, (...args: unknown[]) => {
      const full = typeof args[0] === 'string' ? args[0] : ''
      const prefix = typeof args[1] === 'string' && args.length > 3 ? args[1] : ''
      return prefix ? `${prefix}[REDACTED]` : full.length > 0 ? '[REDACTED]' : ''
    })
  }
  return result
}

const MAX_REDACTION_DEPTH = 16

/** Recursively redacts provider secrets and known API-key patterns from structured frame payloads. */
export function redactProviderSecretsDeep<T>(value: T, secrets: readonly string[] = []): T {
  const seen = new WeakSet<object>()
  const visit = (node: unknown, depth: number): unknown => {
    if (typeof node === 'string') {
      return redactProviderSecrets(node, secrets)
    }
    if (typeof node !== 'object' || node === null || depth >= MAX_REDACTION_DEPTH) {
      return node
    }
    if (seen.has(node)) {
      return '[Circular]'
    }
    seen.add(node)
    if (Array.isArray(node)) {
      return node.map((item) => visit(item, depth + 1))
    }
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(node)) {
      out[key] = visit(entry, depth + 1)
    }
    return out
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: structure-preserving recursive string redaction returns the same runtime shape as input T.
  return visit(value, 0) as T
}

export type BotProviderErrorDetails = {
  statusCode?: number
  requestId?: string | null
  retryable?: boolean
  providerId?: string
  executionHostId?: string
  referencedByBotIds?: readonly string[]
  secrets?: readonly string[]
  cause?: unknown
}

export class BotProviderError extends Error {
  readonly code: BotProviderErrorCode
  readonly statusCode?: number
  readonly requestId: string | null
  readonly retryable: boolean
  readonly providerId?: string
  readonly executionHostId?: string
  readonly referencedByBotIds?: readonly string[]

  constructor(code: BotProviderErrorCode, message: string, details: BotProviderErrorDetails = {}) {
    super(redactProviderSecrets(message, details.secrets), { cause: details.cause })
    this.name = 'BotProviderError'
    this.code = code
    this.statusCode = details.statusCode
    this.requestId = details.requestId ?? null
    this.retryable = details.retryable ?? false
    this.providerId = details.providerId
    this.executionHostId = details.executionHostId
    this.referencedByBotIds = details.referencedByBotIds
  }
}

export function isBotProviderError(error: unknown): error is BotProviderError {
  return error instanceof BotProviderError
}

function readHeaderCaseInsensitive(
  headers: Readonly<Record<string, string | undefined>> | Headers | undefined,
  names: readonly string[]
): string | null {
  if (!headers) {
    return null
  }
  if (headers instanceof Headers) {
    for (const name of names) {
      const value = headers.get(name)?.trim()
      if (value) {
        return value
      }
    }
    return null
  }
  const lowered = new Map<string, string>()
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined) {
      lowered.set(key.toLowerCase(), value)
    }
  }
  for (const name of names) {
    const value = lowered.get(name.toLowerCase())?.trim()
    if (value) {
      return value
    }
  }
  return null
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function extractUpstreamError(body: string): { type?: string; message?: string } {
  const trimmed = body.trim()
  if (!trimmed) {
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (!isPlainRecord(parsed)) {
      return { message: trimmed.slice(0, 300) }
    }
    const errObj = isPlainRecord(parsed.error) ? parsed.error : null
    const type = typeof errObj?.type === 'string' ? errObj.type : undefined
    const message =
      typeof errObj?.message === 'string'
        ? errObj.message
        : typeof parsed.message === 'string'
          ? parsed.message
          : undefined
    return { type, message }
  } catch {
    return { message: trimmed.slice(0, 300) }
  }
}

const QUOTA_OR_SPEND_PATTERN =
  /credit balance|insufficient[_\s-]?credits?|insufficient[_\s-]?quota|spend(?:ing)? limit|billing|usage limit|monthly limit/i
const MODEL_UNAVAILABLE_PATTERN =
  /model[_\s-]?not[_\s-]?found|model.*not found|model.*not available|does not exist|unsupported model|model:\s/i
const AUTH_ERROR_PATTERN =
  /authentication_error|permission_error|invalid[_\s-]?x-api-key|invalid[_\s-]?api[_\s-]?key|unauthorized|forbidden/i

export type ClassifiedProviderFailure = {
  code: BotProviderErrorCode
  message: string
  statusCode: number
  requestId: string | null
  retryable: boolean
  providerId?: string
}

function failureSummary(
  code: BotProviderErrorCode,
  label: string,
  statusCode: number,
  summary: string,
  requestId: string | null,
  retryable: boolean,
  providerId?: string
): ClassifiedProviderFailure {
  const message = `${label} (HTTP ${statusCode}): ${summary}`
  return { code, message, statusCode, requestId, retryable, providerId }
}

/** Preserve upstream error semantics instead of collapsing failures into a single balance error. */
export function classifyProviderHttpFailure(input: {
  status: number
  body: string
  headers?: Readonly<Record<string, string | undefined>> | Headers
  providerId?: string
  secrets?: readonly string[]
}): ClassifiedProviderFailure {
  const requestId = readHeaderCaseInsensitive(input.headers, [
    'request-id',
    'x-request-id',
    'anthropic-request-id'
  ])
  const upstream = extractUpstreamError(input.body)
  const rawSummary = upstream.message ?? `HTTP ${input.status}`
  const summary = redactProviderSecrets(rawSummary, input.secrets)
  const type = upstream.type ?? ''

  if (input.status === 401 || input.status === 403 || AUTH_ERROR_PATTERN.test(type)) {
    return failureSummary(
      'auth_failed',
      'Authentication failed',
      input.status,
      summary,
      requestId,
      false,
      input.providerId
    )
  }

  if (
    input.status === 402 ||
    QUOTA_OR_SPEND_PATTERN.test(summary) ||
    QUOTA_OR_SPEND_PATTERN.test(type)
  ) {
    return failureSummary(
      'quota_exceeded',
      'Quota or spend limit reached',
      input.status,
      summary,
      requestId,
      false,
      input.providerId
    )
  }

  if (input.status === 429 || type === 'rate_limit_error') {
    return failureSummary(
      'rate_limited',
      'Rate limit exceeded',
      input.status,
      summary,
      requestId,
      true,
      input.providerId
    )
  }

  if (
    input.status === 404 ||
    (type === 'not_found_error' && MODEL_UNAVAILABLE_PATTERN.test(summary)) ||
    MODEL_UNAVAILABLE_PATTERN.test(summary)
  ) {
    return failureSummary(
      'model_unavailable',
      'Model unavailable',
      input.status,
      summary,
      requestId,
      false,
      input.providerId
    )
  }

  if (input.status >= 500) {
    return failureSummary(
      'protocol_error',
      'Provider server error',
      input.status,
      summary,
      requestId,
      true,
      input.providerId
    )
  }

  return failureSummary(
    'protocol_error',
    'Provider protocol error',
    input.status,
    summary,
    requestId,
    false,
    input.providerId
  )
}

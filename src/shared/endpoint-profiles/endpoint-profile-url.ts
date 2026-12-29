import type { EndpointProfileProtocol } from './endpoint-profile-types'

const BASE_URL_MAX_LENGTH = 2_048
const BASE_URL_INVALID_MESSAGE = 'Enter a full base URL, such as https://api.example.com/v1'
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
// OpenRouter alone lists about 500.
const MODEL_ID_MAX_COUNT = 2_000
const MODEL_ID_MAX_LENGTH = 200

/** Returns the base URL without trailing slashes; throws a message safe to show. */
export function normalizeEndpointBaseUrl(raw: string): string {
  const trimmed = raw.trim()
  let url: URL
  try {
    if (trimmed.length > BASE_URL_MAX_LENGTH) {
      throw new Error('too long')
    }
    url = new URL(trimmed)
  } catch {
    throw new Error(BASE_URL_INVALID_MESSAGE)
  }
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))
  ) {
    throw new Error('The base URL must use https (http is only allowed for localhost)')
  }
  // fetch refuses these, and its error would echo the password.
  if (url.username || url.password) {
    throw new Error('Put the key in the API key field, not in the base URL')
  }
  if (url.search || url.hash) {
    throw new Error('The base URL cannot include a query or fragment')
  }
  // A linear scan: /\/+$/ backtracks quadratically on long slash runs.
  let end = url.pathname.length
  while (end > 0 && url.pathname[end - 1] === '/') {
    end--
  }
  const normalized = `${url.protocol}//${url.host}${url.pathname.slice(0, end)}`
  // Percent-encoding can grow the path; a stored URL must pass this check again.
  if (normalized.length > BASE_URL_MAX_LENGTH) {
    throw new Error(BASE_URL_INVALID_MESSAGE)
  }
  return normalized
}

/** Anthropic-compatible bases omit /v1, which the models route carries. */
export function endpointModelsUrl(protocol: EndpointProfileProtocol, baseUrl: string): string {
  const base = normalizeEndpointBaseUrl(baseUrl)
  if (protocol === 'anthropic' && !base.endsWith('/v1')) {
    return `${base}/v1/models`
  }
  return `${base}/models`
}

/** Both protocols answer `{ data: [{ id }] }`; returns null for anything else. */
export function parseEndpointModelIds(payload: unknown): string[] | null {
  if (typeof payload !== 'object' || payload === null || !('data' in payload)) {
    return null
  }
  const { data } = payload
  if (!Array.isArray(data)) {
    return null
  }
  const ids = new Set<string>()
  for (const entry of data) {
    const id: unknown =
      typeof entry === 'object' && entry !== null && 'id' in entry ? entry.id : undefined
    if (typeof id === 'string' && id.length > 0 && id.length <= MODEL_ID_MAX_LENGTH) {
      ids.add(id)
    }
    if (ids.size >= MODEL_ID_MAX_COUNT) {
      break
    }
  }
  return [...ids]
}

/** Keys carry no whitespace or control characters; one in a header would split it. */
export function isEndpointApiKeyShape(key: string): boolean {
  return key.length > 0 && !/[\s\p{Cc}]/u.test(key)
}

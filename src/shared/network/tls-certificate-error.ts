// OpenSSL/BoringSSL/Node TLS error codes caused by an untrusted root or intermediate CA.
export const TLS_TRUST_ERROR_CODES: ReadonlySet<string> = new Set([
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_UNTRUSTED',
  'CERT_AUTHORITY_INVALID',
  'CERT_SIGNATURE_FAILURE',
  'ERR_CERT_AUTHORITY_INVALID',
  'SEC_E_UNTRUSTED_ROOT'
])

const CHROMIUM_UNTRUSTED_CERT_RE = /net::ERR_CERT_AUTHORITY_INVALID\b/
const MAX_ERROR_CHAIN_DEPTH = 6
const MAX_ERROR_CHAIN_NODES = 16

function extractErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return null
  }
  return typeof error.code === 'string' ? error.code : null
}

/** Walks `cause`, Linear SDK `raw`, and `AggregateError.errors` to find a CA trust failure code. */
export function findTlsTrustErrorCode(error: unknown): string | null {
  const queue: { value: unknown; depth: number }[] = [{ value: error, depth: 0 }]
  const seen = new Set<unknown>()

  while (queue.length > 0 && seen.size < MAX_ERROR_CHAIN_NODES) {
    const next = queue.shift()
    if (
      !next ||
      next.value === null ||
      next.value === undefined ||
      next.depth > MAX_ERROR_CHAIN_DEPTH
    ) {
      continue
    }
    const current = next.value
    if (typeof current !== 'object' || seen.has(current)) {
      continue
    }
    seen.add(current)

    const code = extractErrorCode(current)
    if (code && TLS_TRUST_ERROR_CODES.has(code)) {
      return code
    }
    if (current instanceof Error && CHROMIUM_UNTRUSTED_CERT_RE.test(current.message)) {
      return 'ERR_CERT_AUTHORITY_INVALID'
    }

    if (current instanceof Error && current.cause !== undefined) {
      queue.push({ value: current.cause, depth: next.depth + 1 })
    }
    if ('raw' in current && current.raw !== undefined) {
      queue.push({ value: current.raw, depth: next.depth + 1 })
    }
    if (current instanceof AggregateError) {
      for (const inner of current.errors.slice(0, MAX_ERROR_CHAIN_NODES)) {
        queue.push({ value: inner, depth: next.depth + 1 })
      }
    }
  }

  return null
}

export const TLS_TRUST_SETTINGS_HINT =
  'If you are behind a corporate VPN or TLS-inspecting proxy, enable "Trust system root certificates" in Settings > Advanced > Network.'

export function formatTlsTrustErrorMessage(error: unknown): string | null {
  const code = findTlsTrustErrorCode(error)
  if (!code) {
    return null
  }
  return `TLS certificate verification failed (${code}). ${TLS_TRUST_SETTINGS_HINT}`
}

export function withTlsTrustErrorHint(error: unknown): unknown {
  const message = formatTlsTrustErrorMessage(error)
  return message ? new Error(message, { cause: error }) : error
}

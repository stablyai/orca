export const WEBHOOK_SECRET_PREFIX = 'whsec_'

const MIN_SECRET_BYTES = 24
const MAX_SECRET_BYTES = 64
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64_STRICT_RE = /^[A-Za-z0-9+/]+={0,2}$/

/** Pure canonical validation for `whsec_<base64>` secrets shared by RPC schema, store load, and signer. */
export function isValidWebhookSecretFormat(secret: string): boolean {
  if (!secret.startsWith(WEBHOOK_SECRET_PREFIX)) {
    return false
  }
  const encoded = secret.slice(WEBHOOK_SECRET_PREFIX.length)
  if (encoded.length === 0 || encoded.length % 4 !== 0 || !BASE64_STRICT_RE.test(encoded)) {
    return false
  }
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0
  const byteLength = (encoded.length / 4) * 3 - padding
  if (byteLength < MIN_SECRET_BYTES || byteLength > MAX_SECRET_BYTES) {
    return false
  }
  // Ensure trailing unused bits in the final base64 sextet are zero so base64 round-trips canonically.
  if (padding === 1) {
    const lastValue = BASE64_ALPHABET.indexOf(encoded.at(-2) ?? '')
    if ((lastValue & 0x03) !== 0) {
      return false
    }
  } else if (padding === 2) {
    const lastValue = BASE64_ALPHABET.indexOf(encoded.at(-3) ?? '')
    if ((lastValue & 0x0f) !== 0) {
      return false
    }
  }
  return true
}

import { isHighSurrogate, isLowSurrogate } from '../text/surrogate-safe-text-slice'

/**
 * The longest prefix of `value` that fits in `maxBytes` of UTF-8 without splitting a UTF-16
 * surrogate pair.
 */
export function boundedUtf8Prefix(value: string, maxBytes: number): string {
  if (!(maxBytes > 0) || value.length === 0) {
    return ''
  }
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) {
    return value
  }
  let low = 0
  let high = Math.min(value.length, Math.floor(maxBytes))
  while (low < high) {
    const midpoint = Math.ceil((low + high) / 2)
    if (Buffer.byteLength(value.slice(0, midpoint), 'utf8') <= maxBytes) {
      low = midpoint
    } else {
      high = midpoint - 1
    }
  }
  // A lone high surrogate encodes as 3-byte U+FFFD in UTF-8, so binary search can land
  // between a surrogate pair when 3 bytes fit but the full 4-byte astral character does not.
  if (
    low > 0 &&
    low < value.length &&
    isHighSurrogate(value.charCodeAt(low - 1)) &&
    isLowSurrogate(value.charCodeAt(low))
  ) {
    low -= 1
  }
  return value.slice(0, low)
}

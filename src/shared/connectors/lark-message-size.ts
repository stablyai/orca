// Keep the same conservative payload budget for cards and opt-in plain messages.
export const LARK_MESSAGE_MAX_BYTES = 24 * 1024
export const LARK_PLAIN_LIMIT =
  'Feishu / Lark plain text needs a nonblank message within 24 KiB including JSON.'

// Check the input before journalling and again after native mentions have expanded.
export function fitsLarkPlainMessage(text: string): boolean {
  return (
    text.length <= LARK_MESSAGE_MAX_BYTES &&
    text.trim().length > 0 &&
    new TextEncoder().encode(JSON.stringify({ text })).length <= LARK_MESSAGE_MAX_BYTES
  )
}

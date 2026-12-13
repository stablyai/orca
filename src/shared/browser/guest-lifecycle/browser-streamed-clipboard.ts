import { isClipboardTextByteLengthOverLimit } from '../../clipboard/clipboard-text'

export const STREAMED_BROWSER_CLIPBOARD_CHANNEL = 'browser:streamed-clipboard-write'
export const STREAMED_BROWSER_CLIPBOARD_MAX_BYTES = 256 * 1024

export function readStreamedBrowserClipboardText(reply: unknown): string | undefined {
  if (typeof reply !== 'object' || reply === null || !('clipboardText' in reply)) {
    return
  }
  const { clipboardText } = reply
  return typeof clipboardText === 'string' &&
    !isClipboardTextByteLengthOverLimit(clipboardText, STREAMED_BROWSER_CLIPBOARD_MAX_BYTES)
    ? clipboardText
    : undefined
}

import { isClipboardTextByteLengthOverLimit } from '../../clipboard/clipboard-text'

export const STREAMED_BROWSER_CLIPBOARD_CHANNEL = 'browser:streamedClipboardWrite'
export const STREAMED_BROWSER_CLIPBOARD_ENABLED_CHANNEL = 'browser:streamedClipboardEnabled'
export const STREAMED_BROWSER_CLIPBOARD_ACK_CHANNEL = 'browser:streamedClipboardAck'
export const STREAMED_BROWSER_CLIPBOARD_MAX_BYTES = 256 * 1024

export function isStreamedBrowserClipboardTextWithinLimit(text: string): boolean {
  return !isClipboardTextByteLengthOverLimit(text, STREAMED_BROWSER_CLIPBOARD_MAX_BYTES)
}

export function isStreamedBrowserClipboardKey(key: string): boolean {
  return (
    key === 'Enter' ||
    key === 'Shift+Enter' ||
    key === 'Space' ||
    key === 'Shift+Space' ||
    key === ' ' ||
    /^(?:Meta|Control)\+/.test(key)
  )
}

const LOOPBACK_V4 =
  /^127\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/

export function isAllowedStreamedClipboardFrameUrl(url: string | undefined): boolean {
  if (!url || url === 'about:srcdoc' || url === 'about:blank') {
    return Boolean(url)
  }
  const isBlob = url.startsWith('blob:')
  try {
    const { protocol, hostname: h } = new URL(isBlob ? url.slice(5) : url)
    return (
      protocol === 'https:' ||
      (protocol === 'file:' && !isBlob) ||
      (protocol === 'http:' &&
        (h === 'localhost' || h.endsWith('.localhost') || h === '[::1]' || LOOPBACK_V4.test(h)))
    )
  } catch {
    return false
  }
}

export function readStreamedBrowserClipboardText(reply: unknown): string | undefined {
  if (typeof reply !== 'object' || reply === null || !('clipboardText' in reply)) {
    return
  }
  const { clipboardText } = reply
  return typeof clipboardText === 'string' &&
    isStreamedBrowserClipboardTextWithinLimit(clipboardText)
    ? clipboardText
    : undefined
}

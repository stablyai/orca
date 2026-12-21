import { describe, expect, it } from 'vitest'
import { NATIVE_CHAT_VISUAL_MAX_BYTES } from './native-chat-visual-directive'
import {
  buildNativeChatVisualAttachmentDocument,
  decodeNativeChatVisualAttachmentHtml,
  readNativeChatVisualAttachment,
  resolveNativeChatVisualAttachmentPath
} from './native-chat-visual-attachment'

const STORE_A =
  '/Users/test/.orca/agent-session-attachments/11111111-2222-3333-4444-555555555555/chart.html'
const STORE_B =
  '/Users/test/.orca/agent-session-attachments/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee/chart.html'
const STORE_WIN =
  'C:\\Users\\test\\.orca\\agent-session-attachments\\11111111-2222-3333-4444-555555555555\\report.html'

function encodeBytes(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64')
}

function makeRangeReader(bytes: Uint8Array, snapshot = 'a'.repeat(64)) {
  return async (request: { offset: number; length: number }) => {
    const slice = bytes.subarray(request.offset, request.offset + request.length)
    return {
      snapshot,
      size: bytes.byteLength,
      bytesRead: slice.byteLength,
      contentBase64: encodeBytes(slice),
      eof: request.offset + slice.byteLength >= bytes.byteLength
    }
  }
}

describe('resolveNativeChatVisualAttachmentPath', () => {
  it('resolves the first committed attachment store path matching basename on POSIX and Windows', () => {
    expect(
      resolveNativeChatVisualAttachmentPath(
        ['/tmp/not-a-store/chart.html', STORE_A, STORE_B],
        'chart.html'
      )
    ).toBe(STORE_A)
    expect(resolveNativeChatVisualAttachmentPath([STORE_WIN], 'report.html')).toBe(STORE_WIN)
  })

  it('rejects non-store paths, mismatched basenames, and invalid visual filenames', () => {
    expect(resolveNativeChatVisualAttachmentPath(['/tmp/chart.html'], 'chart.html')).toBeNull()
    expect(resolveNativeChatVisualAttachmentPath([STORE_A], 'other.html')).toBeNull()
    expect(resolveNativeChatVisualAttachmentPath([STORE_A], '../chart.html')).toBeNull()
  })
})

describe('decodeNativeChatVisualAttachmentHtml & readNativeChatVisualAttachment', () => {
  it('enforces the 512 KiB size cap and rejects NUL bytes and invalid UTF-8', () => {
    const exact = new Uint8Array(NATIVE_CHAT_VISUAL_MAX_BYTES).fill(0x61)
    expect(decodeNativeChatVisualAttachmentHtml(encodeBytes(exact)).ok).toBe(true)

    const over = new Uint8Array(NATIVE_CHAT_VISUAL_MAX_BYTES + 1).fill(0x61)
    expect(decodeNativeChatVisualAttachmentHtml(encodeBytes(over))).toEqual({
      ok: false,
      reason: 'too_large'
    })

    const withNul = new Uint8Array([0x3c, 0x70, 0x3e, 0x00, 0x3c, 0x2f, 0x70, 0x3e])
    expect(decodeNativeChatVisualAttachmentHtml(encodeBytes(withNul))).toEqual({
      ok: false,
      reason: 'not_text'
    })

    const badUtf8 = new Uint8Array([0xff, 0xfe, 0x3c, 0x70, 0x3e])
    expect(decodeNativeChatVisualAttachmentHtml(encodeBytes(badUtf8))).toEqual({
      ok: false,
      reason: 'not_text'
    })
  })

  it('computes fail-closed hasLocalImages and staticLinks from attachment HTML', async () => {
    const htmlWithLocalImg =
      '<div><img src="plot.png"><a href="https://example.com/report">Open</a></div>'
    const readLocal = await readNativeChatVisualAttachment({
      read: makeRangeReader(new TextEncoder().encode(htmlWithLocalImg), 'b'.repeat(64)),
      path: STORE_A
    })
    expect(readLocal.ok).toBe(true)
    if (readLocal.ok) {
      expect(readLocal.document.hasLocalImages).toBe(true)
      expect(readLocal.document.revision).toBe('b'.repeat(64))
      expect(readLocal.document.staticLinks.has('https://example.com/report')).toBe(true)
    }

    const cleanDoc = buildNativeChatVisualAttachmentDocument({
      path: STORE_A,
      snapshot: 'c'.repeat(64),
      html: '<div><h1>Clean chart</h1></div>'
    })
    expect(cleanDoc.hasLocalImages).toBe(false)
    expect(cleanDoc.staticLinks.size).toBe(0)
  })

  it('returns too_large when the range probe exceeds 512 KiB without reading the body', async () => {
    const overBytes = new Uint8Array(NATIVE_CHAT_VISUAL_MAX_BYTES + 1).fill(0x61)
    const result = await readNativeChatVisualAttachment({
      read: makeRangeReader(overBytes),
      path: STORE_A
    })
    expect(result).toEqual({ ok: false, reason: 'too_large' })
  })
})

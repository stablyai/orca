import { describe, expect, it } from 'vitest'
import {
  PLUGIN_CHAT_DRAFT_MAX_ATTACHMENT_BYTES,
  chatInsertDraftParams,
  formatPluginChatDraftText,
  matchesPluginChatDraftImageSignature
} from './plugin-host-api-chat-draft'

const PNG_HEADER = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const JPEG_HEADER = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])
const GIF_HEADER = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0])
const WEBP_HEADER = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])

describe('chat.insertDraft validation and formatting', () => {
  it('requires at least one of text, quotes, or attachments', () => {
    expect(chatInsertDraftParams.safeParse({}).success).toBe(false)
    expect(chatInsertDraftParams.safeParse({ text: '   ' }).success).toBe(false)
    expect(chatInsertDraftParams.safeParse({ text: 'hello' }).success).toBe(true)
    expect(
      chatInsertDraftParams.safeParse({
        quotes: [{ label: 'Section 1', quote: 'body', note: 'check this', locator: 'p-1' }]
      }).success
    ).toBe(true)
    expect(
      chatInsertDraftParams.safeParse({
        attachments: [{ name: 'shot.png', mimeType: 'image/png', bytes: PNG_HEADER.buffer }]
      }).success
    ).toBe(true)
  })

  it('rejects oversized combined attachments and control characters in locators', () => {
    const halfPlusOne = new Uint8Array(Math.floor(PLUGIN_CHAT_DRAFT_MAX_ATTACHMENT_BYTES / 2) + 1)
    expect(
      chatInsertDraftParams.safeParse({
        attachments: [
          { name: 'a.png', mimeType: 'image/png', bytes: halfPlusOne },
          { name: 'b.png', mimeType: 'image/png', bytes: halfPlusOne }
        ]
      }).success
    ).toBe(false)
    expect(
      chatInsertDraftParams.safeParse({
        quotes: [{ label: 'bad', locator: 'x\u0000y' }]
      }).success
    ).toBe(false)
  })

  it('verifies image magic bytes match declared MIME types', () => {
    expect(matchesPluginChatDraftImageSignature('image/png', PNG_HEADER)).toBe(true)
    expect(matchesPluginChatDraftImageSignature('image/jpeg', JPEG_HEADER)).toBe(true)
    expect(matchesPluginChatDraftImageSignature('image/gif', GIF_HEADER)).toBe(true)
    expect(matchesPluginChatDraftImageSignature('image/webp', WEBP_HEADER)).toBe(true)
    expect(matchesPluginChatDraftImageSignature('image/png', JPEG_HEADER)).toBe(false)
    expect(matchesPluginChatDraftImageSignature('image/png', new Uint8Array(4))).toBe(false)
  })

  it('strips hidden characters, escapes label backslashes, and encodes parens in citation links', () => {
    const formatted = formatPluginChatDraftText({
      sourceRelativePath: 'notes/my doc (1).notes.json',
      quotes: [
        {
          label: 'Sec\u200B\n[1]\\',
          quote: 'line 1\nline 2\u202E',
          note: 'fix\u200B this',
          locator: 'block (3)/sub'
        }
      ],
      text: 'Please review\uFEFF'
    })
    expect(formatted).toBe(
      '[Sec \\[1\\]\\\\](notes/my%20doc%20%281%29.notes.json#block%20%283%29%2Fsub)\n> line 1\n> line 2\nfix this\n\nPlease review'
    )
  })

  it('returns empty string when text and quotes contain only hidden characters', () => {
    expect(
      formatPluginChatDraftText({
        text: '\u200B\uFEFF',
        quotes: [{ label: '\u202E', quote: '\u200B', note: '\u200C' }]
      })
    ).toBe('')
  })
})

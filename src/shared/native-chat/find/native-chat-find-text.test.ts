import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../native-chat-types'
import { NATIVE_CHAT_FIND_SEGMENT_BREAK } from './native-chat-find-match-count'
import { nativeChatFindSource, nativeChatFindText } from './native-chat-find-text'

function message(role: 'user' | 'assistant', text: string): NativeChatMessage {
  return {
    id: 'msg-1',
    role,
    source: 'transcript',
    timestamp: 1,
    blocks: [{ type: 'text', text }]
  }
}

describe('nativeChatFindSource with carded text attachments', () => {
  it('excludes hidden carded attachment paths from user find text and returns null for file-only messages', () => {
    const withText = message(
      'user',
      '@"/Users/alex/Downloads/quarterly report 2.pdf" sorry heres the full one'
    )
    const source = nativeChatFindSource(withText)
    expect(source).toBe('sorry heres the full one')
    expect(nativeChatFindText(source!)).toBe('sorry heres the full one')

    const fileOnly = message('user', '@"/Users/alex/Downloads/quarterly report 2.pdf"')
    expect(nativeChatFindSource(fileOnly)).toBeNull()

    const assistant = message('assistant', 'See @"/Users/alex/Downloads/quarterly report 2.pdf"')
    expect(nativeChatFindSource(assistant)).toBe(
      'See @"/Users/alex/Downloads/quarterly report 2.pdf"'
    )
  })
})

it('reads a Claude Code insight as the callout the transcript draws', () => {
  const reply = [
    'Done.',
    '`★ Insight ─────────────────────────────────────`',
    '- first',
    '- second',
    '`─────────────────────────────────────────────────`',
    'After'
  ].join('\n')
  expect(nativeChatFindText(reply).split(NATIVE_CHAT_FIND_SEGMENT_BREAK)).toEqual([
    'Done.',
    'Insight',
    'first',
    'second',
    'After'
  ])
})

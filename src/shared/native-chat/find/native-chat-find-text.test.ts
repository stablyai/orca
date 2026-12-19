import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../native-chat-types'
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

it('indexes a local reply by its own prose, not the excerpt in its quote chip', () => {
  const reply = message(
    'user',
    '> Replying to the earlier message from Orca:\n> One earlier match.\n> Another hidden match.\n\nA new match.'
  )
  expect(nativeChatFindSource(reply)).toBe('A new match.')
})

it('keeps a connector asker quote in Find because the transcript draws it as prose', () => {
  const asker: NativeChatMessage = {
    ...message('user', '> Replying to my earlier message:\n> needle\n\nA new match.'),
    asker: {
      source: 'lark',
      userId: 'u1',
      name: 'Ann',
      role: 'owner',
      place: { kind: 'group_message', id: 'g1' }
    }
  }
  expect(nativeChatFindSource(asker)).toBe(
    '> Replying to my earlier message:\n> needle\n\nA new match.'
  )
})

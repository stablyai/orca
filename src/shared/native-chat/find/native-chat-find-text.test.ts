import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../native-chat-types'
import { NATIVE_CHAT_FIND_SEGMENT_BREAK } from './native-chat-find-match-count'
import {
  nativeChatFindMessageText,
  nativeChatFindSource,
  nativeChatFindText
} from './native-chat-find-text'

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

  it('counts a stored file an agent reply names once, by its card, and keeps other @ paths', () => {
    const stored =
      '/home/bot/.config/orca/agent-session-attachments/f36a7726-a8ef-4a43-be04-dc00aed42659/report.pdf'
    expect(
      nativeChatFindSource(message('assistant', `Attached @${stored}. Read @/src/app.ts.`))
    ).toBe('Attached. Read @/src/app.ts.')
  })

  it('keeps card names of stored reply files findable, as drawn and after the prose', () => {
    const dir =
      '/home/bot/.config/orca/agent-session-attachments/f36a7726-a8ef-4a43-be04-dc00aed42659'
    expect(nativeChatFindMessageText(message('assistant', `@${dir}/report.pdf`))).toBe('report.pdf')
    expect(
      nativeChatFindMessageText(
        message('assistant', `Made @${dir}/__q3__.pdf and @${dir}/chart.png.`)
      )
    ).toBe('Made and.\u0000__q3__.pdf\u0000chart.png')
    // The pasted-text card shows a translated label, which the host can't know.
    expect(nativeChatFindMessageText(message('assistant', `@${dir}/orca-paste-1.txt`))).toBe('')
    expect(nativeChatFindMessageText(message('user', `@${dir}/report.pdf`))).toBe('')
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

import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../native-chat-types'
import { deriveNativeChatStreamingText } from './native-chat-streaming'

function textMessage(
  role: NativeChatMessage['role'],
  text: string,
  extra?: Partial<NativeChatMessage>
): NativeChatMessage {
  return {
    id: `${role}-${text.length}`,
    role,
    blocks: [{ type: 'text', text }],
    timestamp: 1,
    source: 'transcript',
    ...extra
  }
}

const toolRow: NativeChatMessage = {
  id: 'tool-1',
  role: 'tool',
  blocks: [{ type: 'tool-result', output: 'ok' }],
  timestamp: 2,
  source: 'transcript'
}

describe('deriveNativeChatStreamingText', () => {
  it('hides status-normalized, single-line collapsed, and long previews once the reply arrives', () => {
    const crlfReply = textMessage('assistant', 'Step 1\r\n\r\n\r\nStep 2\u2028Step 3')
    expect(
      deriveNativeChatStreamingText({
        messages: [crlfReply, toolRow],
        previewText: 'Step 1\n\nStep 2\nStep 3',
        working: true
      })
    ).toBeNull()
    expect(
      deriveNativeChatStreamingText({
        messages: [crlfReply, toolRow],
        previewText: 'Step 1 Step 2 Step 3',
        working: true
      })
    ).toBeNull()
    expect(
      deriveNativeChatStreamingText({
        messages: [textMessage('assistant', 'Step 1 Step 2 Step 3'), toolRow],
        previewText: 'Step 1\u2028Step 2\r\nStep 3',
        working: true
      })
    ).toBeNull()

    const repeatedPrefix = 'shared prefix text '.repeat(5)
    const multiHitReply = textMessage(
      'assistant',
      `${repeatedPrefix}first\r\n${repeatedPrefix}second`
    )
    expect(
      deriveNativeChatStreamingText({
        messages: [multiHitReply, toolRow],
        previewText: `${repeatedPrefix.trim()}\n\nsecond`,
        working: true
      })
    ).toBeNull()
    expect(
      deriveNativeChatStreamingText({
        messages: [multiHitReply, toolRow],
        previewText: `${repeatedPrefix.trim()}\n\nthird`,
        working: true
      })
    ).toBe(`${repeatedPrefix.trim()}\n\nthird`)
  })

  it('hides extending previews only on an active trailing reply, never after tools or thoughts', () => {
    expect(
      deriveNativeChatStreamingText({
        messages: [textMessage('assistant', 'Line 1\r\nLine 2')],
        previewText: 'Line 1 Line 2 Line 3',
        working: true
      })
    ).toBeNull()

    expect(
      deriveNativeChatStreamingText({
        messages: [textMessage('assistant', 'Done.'), toolRow],
        previewText: 'Done. Tests passed.',
        working: true
      })
    ).toBe('Done. Tests passed.')

    const closedMixed: NativeChatMessage = {
      id: 'mixed-1',
      role: 'assistant',
      blocks: [
        { type: 'text', text: 'Done.' },
        { type: 'tool-call', name: 'Bash', input: {} }
      ],
      timestamp: 1,
      source: 'transcript'
    }
    expect(
      deriveNativeChatStreamingText({
        messages: [closedMixed],
        previewText: 'Done. Tests passed.',
        working: true
      })
    ).toBe('Done. Tests passed.')
    expect(
      deriveNativeChatStreamingText({
        messages: [closedMixed],
        previewText: 'Done.',
        working: true
      })
    ).toBeNull()
  })

  it('keeps genuine new shorter replies visible and resets across non-queued user messages', () => {
    expect(
      deriveNativeChatStreamingText({
        messages: [textMessage('assistant', 'Checking the full workspace now.')],
        previewText: 'Done.',
        working: true
      })
    ).toBe('Done.')
    expect(
      deriveNativeChatStreamingText({
        messages: [textMessage('assistant', 'Done.'), textMessage('user', 'Again')],
        previewText: 'Done.',
        working: true
      })
    ).toBe('Done.')
    expect(
      deriveNativeChatStreamingText({
        messages: [
          textMessage('assistant', 'Line 1\nLine 2'),
          textMessage('user', 'Next', { queued: true })
        ],
        previewText: 'Line 1 Line 2',
        working: true
      })
    ).toBeNull()
  })
})

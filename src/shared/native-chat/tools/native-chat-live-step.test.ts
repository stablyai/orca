import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../native-chat-types'
import { nativeChatLiveTail } from './native-chat-live-step'

const callRow = (fields: Partial<NativeChatMessage> = {}): NativeChatMessage => ({
  id: 'call-row',
  role: 'assistant',
  blocks: [
    { type: 'tool-call', name: 'Bash', input: { command: 'ls' }, callId: 'c1', state: 'completed' }
  ],
  timestamp: 1_000,
  source: 'transcript',
  ...fields
})

describe('nativeChatLiveTail after a tool', () => {
  it('anchors the quiet pause on the host end time the row carries', () => {
    // Why: a chat remounted during the pause needs a host anchor to keep counting from the call's end.
    const tail = nativeChatLiveTail([callRow({ completedAt: 4_500 })], () => true)
    expect(tail).toMatchObject({ kind: 'quiet', afterTool: true, startedAt: 4_500 })
  })

  it('anchors on the latest end when a tool above a thought ended after the newest one', () => {
    const thought = callRow({
      id: 'thought',
      role: 'reasoning',
      blocks: [{ type: 'text', text: 'Hm' }]
    })
    const tail = nativeChatLiveTail(
      [callRow({ id: 'a', completedAt: 9_000 }), thought, callRow({ id: 'b', completedAt: 4_500 })],
      () => true
    )
    expect(tail).toMatchObject({ kind: 'quiet', afterTool: true, startedAt: 9_000 })
  })

  it('leaves the pause unanchored when the row has no host end time', () => {
    const tail = nativeChatLiveTail([callRow()], () => true)
    expect(tail).toMatchObject({ kind: 'quiet', afterTool: true })
    expect(tail.kind === 'quiet' && tail.startedAt).toBeUndefined()
  })
})

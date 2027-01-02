import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../native-chat-types'
import { selectStructuredAgentTurnActivity } from '../transcript/turns/native-chat-turn-activity'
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

describe('selectStructuredAgentTurnActivity', () => {
  const shown = (agent: string, text: string, retry?: { kind: 'connection_error' }) =>
    selectStructuredAgentTurnActivity({ items: [] }, agent, 'turn', {
      turnId: 'turn',
      text,
      ...(retry ? { retry } : {})
    })?.text ?? null

  it('drops the step words an older Codex host leaves up, and keeps what holds up the turn', () => {
    expect(shown('codex', 'Drafting a response')).toBeNull()
    expect(shown('codex', 'Thinking through the request')).toBeNull()
    expect(shown('codex', 'Waiting for 5s')).toBe('Waiting for 5s')
    expect(shown('codex', 'Reconnecting', { kind: 'connection_error' })).toBe('Reconnecting')
    expect(shown('claude', 'Drafting a response')).toBe('Drafting a response')
  })
})

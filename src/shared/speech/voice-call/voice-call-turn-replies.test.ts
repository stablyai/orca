import { expect, it } from 'vitest'
import type { NativeChatMessage } from '../../native-chat/native-chat-types'
import { voiceCallTurnReplies } from './voice-call-turn-replies'

const row = (
  id: string,
  role: 'user' | 'assistant',
  text: string,
  extra: Partial<NativeChatMessage> = {}
): NativeChatMessage => ({
  id,
  role,
  blocks: [{ type: 'text', text }],
  timestamp: null,
  source: 'transcript',
  ...extra
})

const turn = { text: 'yes', after: null }

it("never takes another sender's message that only contains the words", () => {
  const other = [row('u1', 'user', 'yesterday'), row('a1', 'assistant', 'About yesterday')]
  expect(voiceCallTurnReplies(other, turn)).toBeNull()
  const mine = [...other, row('u2', 'user', 'yes'), row('a2', 'assistant', 'Doing it')]
  expect(voiceCallTurnReplies(mine, turn)?.replies.map((reply) => reply.id)).toEqual(['a2'])
})

it('does not count a still-queued message as the end of the reply', () => {
  const messages = [
    row('u1', 'user', 'yes'),
    row('a1', 'assistant', 'Starting'),
    row('u2', 'user', 'and then', { queued: true })
  ]
  expect(voiceCallTurnReplies(messages, turn)?.closed).toBe(false)
})

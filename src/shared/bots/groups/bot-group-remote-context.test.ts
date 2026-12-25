import { expect, it } from 'vitest'
import { remoteAnswerLines } from './bot-group-remote-context'
import type { BotGroupMessage } from '../bot-group-schema'

it('quotes a long remote answer from a whole character when its 16,000-unit tail starts inside an emoji', () => {
  const message: BotGroupMessage = {
    id: 'post',
    groupId: 'group',
    sequence: 1,
    author: { kind: 'owner' },
    text: 'Question',
    createdAt: 1,
    turns: [],
    remoteAsks: [
      {
        environmentId: 'env-s',
        botId: 'bot-0',
        chatSessionId: '55555555-5555-4555-8555-555555555555',
        computer: 'Build Box',
        joinedAfter: 0,
        name: 'Atlas',
        avatar: null,
        agent: 'claude',
        requestId: 'request',
        state: 'sent',
        reply: { kind: 'answer', text: `🟢${'a'.repeat(15_999)}` }
      }
    ]
  }
  expect(remoteAnswerLines(message, null).map(({ text }) => text)).toEqual(['a'.repeat(15_999)])
})

import { expect, it } from 'vitest'
import type { BotGroupMessage } from './bot-group-schema'
import { botGroupPeerLine } from './bot-group-peer-line'

it('keeps the asked member on a routed request line whose private turn was stripped', () => {
  const line = {
    id: 'mail:test',
    groupId: 'group',
    sequence: 3,
    createdAt: 1,
    author: { kind: 'bot', id: 'test', name: 'Test Bot' },
    requester: { id: 'release', name: 'Release Bot' },
    responsibilityRouted: true,
    text: 'Release Bot asked Test Bot',
    turns: []
  } satisfies BotGroupMessage
  expect(botGroupPeerLine(line)).toEqual({ kind: 'asked', from: 'Release Bot', to: 'Test Bot' })
})

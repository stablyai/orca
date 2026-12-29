import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../agent-session/journal/agent-session-journal-types'
import { botGroupRoomTimeline } from './bot-group-room-order'
import type { BotGroupMessage, BotGroupTurn } from './bot-group-schema'
import { botGroupSpeechTimeline } from './bot-group-speech-timeline'

const member = (name: string): BotGroupTurn => ({
  botId: name,
  botName: name,
  operationId: name,
  sessionId: name,
  agent: 'codex',
  avatar: null
})
const say = (text: string, at: number): AgentJournalRenderItem => ({
  itemId: text,
  sequence: at,
  revision: 1,
  observedAt: at,
  turnScope: { kind: 'turn', turnItemId: 't' },
  body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
})

it('interleaves timed room speech without publishing hidden rows from the same turn', () => {
  const rows: AgentJournalRenderItem[] = [
    { ...say('header', 1), itemId: 't', body: { kind: 'turn', turnId: 't', state: 'completed' } },
    say('Please review', 10),
    {
      ...say('private', 11),
      body: { kind: 'message', role: 'reasoning', blocks: [{ type: 'text', text: 'private' }] }
    },
    { ...say('child', 12), agentId: 'child' },
    {
      ...say('mail', 13),
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'mail' }] }
    },
    say('Thanks', 30)
  ]
  const lead = { ...member('A'), reply: 'Please review\n\nThanks', endedAt: 40 }
  const post: BotGroupMessage = {
    id: 'post',
    groupId: 'g',
    sequence: 1,
    createdAt: 1,
    text: 'Check this',
    author: { kind: 'owner' },
    turns: [lead]
  }
  const peer: BotGroupMessage = {
    ...post,
    id: 'mail:B',
    sequence: 2,
    createdAt: 15,
    text: 'Private envelope',
    author: { kind: 'bot', id: 'B', name: 'B' },
    turns: [{ ...member('B'), answer: 'Approved', endedAt: 20 }]
  }
  const page = botGroupRoomTimeline([post, peer])
  const speech = () =>
    botGroupSpeechTimeline(page, new Map([['A', { groupTurnItems: () => rows }]])).map(
      (line) => line.text
    )
  expect(speech()).toEqual(['Check this', 'Please review', 'Approved', 'Thanks'])
  rows[1] = say('Please review', 0)
  expect(speech()).toEqual(['Check this', 'Approved', 'Please review\n\nThanks'])
  rows[1] = say('Not in the room', 10)
  expect(speech()).toEqual(['Check this', 'Approved', 'Please review\n\nThanks'])
})

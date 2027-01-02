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

const room: BotGroupMessage = {
  id: 'room',
  groupId: 'g',
  sequence: 1,
  createdAt: 1,
  author: { kind: 'owner' },
  text: '',
  turns: []
}

it('keeps public words through streaming, interruption and a clipped room preview', () => {
  const header = (state: 'running' | 'interrupted' | 'completed'): AgentJournalRenderItem => ({
    ...say('header', 1),
    itemId: 't',
    body: { kind: 'turn', turnId: 't', state }
  })
  const speech = (turn: BotGroupTurn) =>
    botGroupSpeechTimeline([{ ...room, turns: [turn] }], new Map()).map((line) => line.text)
  const open = {
    ...member('A'),
    frozenItems: [header('running'), say('Checking', 2), { ...say('private', 3), agentId: 'child' }]
  }
  expect(speech(open)).toEqual(['Checking'])
  const notice = (decision: string) => ({
    ...say(
      `<heartbeat><automation_id>job</automation_id><decision>${decision}</decision><message>Ready</message></heartbeat>`,
      2
    ),
    itemId: 'codex:thread:t:1'
  })
  expect(speech({ ...open, frozenItems: [header('running'), notice('NOTIFY')] })).toEqual(['Ready'])
  expect(speech({ ...open, frozenItems: [header('running'), notice('DONT_NOTIFY')] })).toEqual([])
  expect(speech({ ...member('A'), reply: 'Stored only' })).toEqual(['Stored only'])
  expect(speech({ ...open, openerKeepsTurn: true })).toEqual([])
  expect(speech({ ...open, continuedBy: 'next', reply: null })).toEqual([])
  const stopped = {
    ...member('A'),
    reply: null,
    frozenItems: [header('interrupted'), say('Partway', 2)]
  }
  expect(speech(stopped)).toEqual(['Partway'])
  const prefix = 'x'.repeat(4_000)
  const saved = {
    ...member('A'),
    reply: `${prefix}…`,
    frozenItems: [header('completed'), say(prefix, 2), say('End', 3)]
  }
  expect(speech(saved)).toEqual([prefix, 'End'])
  expect(speech({ ...saved, reply: null })).toEqual([])
  expect(
    speech({
      ...member('A'),
      reply: 'Done',
      frozenItems: [
        header('completed'),
        say('First response', 2),
        say('Folded commentary', 3),
        {
          ...say('tool', 4),
          body: {
            kind: 'tool-call',
            name: 'Bash',
            input: { command: 'private' },
            state: 'completed'
          }
        },
        say('Done', 5)
      ]
    })
  ).toEqual(['First response', 'Done'])
})

it('removes quiet markers from paired replies without losing the answer', () => {
  const remoteAsks = ['NO_REPLY', 'Reviewed\n\nNO_REPLY'].map((text, i) => ({
    requestId: String(i),
    environmentId: 'paired',
    computer: 'Laptop',
    chatSessionId: 'home',
    joinedAfter: 0,
    botId: 'peer',
    name: 'Peer',
    avatar: null,
    agent: 'codex' as const,
    state: 'sent' as const,
    reply: { kind: 'answer' as const, text }
  }))
  const lines = botGroupSpeechTimeline([{ ...room, remoteAsks }], new Map())
  expect(lines.map((line) => line.text)).toEqual(['Reviewed'])
})

it('places a resumed answer after posts sent while it was stopped', () => {
  const cut = { ...member('A'), endedAt: 10, reply: 'Partial' }
  const rows: AgentJournalRenderItem[] = [
    { ...say('header', 1), itemId: 't', body: { kind: 'turn', turnId: 't', state: 'running' } },
    say('Resumed', 30)
  ]
  const read = Object.assign(() => rows, {
    stretch: () => ({ items: rows, carryingOn: true as const })
  })
  const lines = botGroupSpeechTimeline(
    [
      { ...room, text: 'Start', turns: [cut] },
      { ...room, id: 'next', sequence: 2, createdAt: 20, text: 'Update' }
    ],
    new Map([['A', { groupTurnItems: read }]])
  )
  expect(lines.map((line) => line.text)).toEqual(['Start', 'Update', 'Resumed'])
})

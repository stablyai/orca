import { expect, it } from 'vitest'
import { chatPaneKey } from '../agent-session/view/chat-pane-address'
import { selectBotRowLine, type BotRowLineInput, type BotRowLineReader } from './bot-row-line'

type Row = { pane: string; state: 'working' | 'done'; text: string | null; at: number }

const read: BotRowLineReader<Row> = {
  paneKey: (row) => row.pane,
  subagent: () => false,
  live: (row) => row.state === 'working',
  needsYou: () => false,
  updatedAt: (row) => row.at,
  status: (row) => row.text,
  at: (row) => row.at
}

const input = (fields: Partial<BotRowLineInput<Row>>): BotRowLineInput<Row> => ({
  paused: false,
  rows: [],
  chatSessionId: null,
  links: [],
  waits: [],
  now: 0,
  ...fields
})

it('a group session working for the bot says so, over its stale home row', () => {
  const line = selectBotRowLine(
    input({
      chatSessionId: 'home-session',
      rows: [{ pane: chatPaneKey('home-session'), state: 'done', text: 'Shipped it', at: 1 }],
      groupWorking: [{ roomName: 'Release room', at: 2 }]
    }),
    read
  )
  expect(line).toEqual({ kind: 'replying', place: { source: null, label: 'Release room' } })
})

it('a group session’s tool is the line, named with its room', () => {
  const line = selectBotRowLine(
    input({ groupWorking: [{ roomName: 'Release room', text: 'Write', at: 2 }] }),
    read
  )
  expect(line).toEqual({
    kind: 'activity',
    place: { source: null, label: 'Release room' },
    text: 'Write',
    at: 2
  })
})

it('an ask needing the owner outranks a group session working', () => {
  const line = selectBotRowLine(
    input({
      rows: [{ pane: 'run-pane', state: 'working', text: 'Waiting', at: 1 }],
      groupWorking: [{ roomName: 'Release room', at: 2 }],
      needsYou: 1
    }),
    read
  )
  expect(line).toEqual({ kind: 'needYouElsewhere', count: 1 })
})

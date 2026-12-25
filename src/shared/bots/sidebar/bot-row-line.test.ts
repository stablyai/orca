// A side chat's name is often just its first message, so a bot's row line never says it, and still
// points at that chat; a thread and a group chat keep the place people know them by.
import { expect, it } from 'vitest'
import { chatPaneKey } from '../../agent-session/view/chat-pane-address'
import { botRowLimit } from '../bot-usage-limit-stop'
import {
  botRowLineText,
  botRowPreviewPaneKey,
  selectBotRowLine,
  type BotRowLineLink,
  type BotRowLineReader
} from './bot-row-line'

type Row = { chat: string; state: 'working' | 'asking' | 'done'; at: number; says: string | null }

const READER: BotRowLineReader<Row> = {
  paneKey: (row) => chatPaneKey(row.chat),
  subagent: () => false,
  live: (row) => row.state !== 'done',
  needsYou: (row) => row.state === 'asking',
  updatedAt: (row) => row.at,
  status: (row) => row.says,
  at: (row) => row.at
}

const SLACK: BotRowLineLink = {
  source: 'slack',
  sessionId: 'slack',
  paneKey: chatPaneKey('slack'),
  title: 'Can you cut the release?',
  place: '#releases',
  lastTurn: 'conversation'
}

const ROOM = 'bot-group-member-1'
const SIDE_TITLE = 'can you compare the two signup forms from last…'
const CHATS = [
  { paneKey: chatPaneKey('side-a'), title: SIDE_TITLE },
  { paneKey: chatPaneKey('side-b'), title: SIDE_TITLE },
  { paneKey: chatPaneKey(ROOM), title: 'Launch room' }
]

function lineOf(...rows: Row[]) {
  const line = selectBotRowLine(
    {
      paused: false,
      rows,
      chatSessionId: 'home',
      links: [SLACK],
      chats: CHATS,
      waits: [],
      now: 100
    },
    READER
  )
  const text =
    line &&
    botRowLineText(
      line,
      (_key, fallback, values) => fallback.replace('{{place}}', String(values?.place)),
      String
    )
  return { text, opens: botRowPreviewPaneKey(line, 'home') }
}

const sideA = { chat: 'side-a', at: 10 } as const
const sideB = { chat: 'side-b', at: 20 } as const

it.each<[string, Row[], string, string]>([
  ['quiet', [{ ...sideA, state: 'done', says: 'Up 12%' }], 'Up 12%', 'side-a'],
  ['at work, no status yet', [{ ...sideA, state: 'working', says: null }], 'Replying', 'side-a'],
  [
    'two at work: the newest',
    [
      { ...sideA, state: 'working', says: 'Read: a.csv' },
      { ...sideB, state: 'working', says: 'Read: b.csv' }
    ],
    'Read: b.csv',
    'side-b'
  ],
  [
    'one asking, ahead of newer work',
    [
      { ...sideA, state: 'asking', says: 'Send the email?' },
      { ...sideB, state: 'working', says: 'Read: b.csv' }
    ],
    'Send the email?',
    'side-a'
  ]
])('leaves out a side chat’s name (%s)', (_name, rows, text, chat) => {
  expect(lineOf(...rows)).toEqual({ text, opens: chatPaneKey(chat) })
})

it('keeps a thread’s place', () => {
  expect(lineOf({ chat: 'slack', state: 'done', at: 5, says: 'Notes ready' }).text).toBe(
    '#releases · Notes ready'
  )
  expect(lineOf({ chat: 'slack', state: 'working', at: 5, says: null }).text).toBe(
    'Replying in #releases'
  )
})

it('keeps a group chat’s room name', () => {
  expect(lineOf({ chat: ROOM, state: 'done', at: 5, says: 'Agenda is set' }).text).toBe(
    'Launch room · Agenda is set'
  )
  expect(lineOf({ chat: ROOM, state: 'working', at: 5, says: null }).text).toBe(
    'Replying in Launch room'
  )
})

it('leaves a side chat’s name out of a usage-limit stop, and keeps a thread’s and a room’s', () => {
  const placeOf = (sessionId: string) =>
    botRowLimit(
      { sessionId, name: `${sessionId} name`, agent: 'claude', at: 200, auto: false },
      null,
      false,
      { chatSessionId: 'home', chats: CHATS },
      (_key, fallback) => fallback
    )?.place
  expect(placeOf('side-a')).toBeNull()
  expect(placeOf('slack')).toBe('slack name')
  expect(placeOf(ROOM)).toBe('Launch room')
})

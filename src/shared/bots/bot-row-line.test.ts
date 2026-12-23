// A side chat's name is often just its first message, so a bot's row line never says it, and still
// points at that chat; a thread keeps the place people know it by.
import { expect, it } from 'vitest'
import { chatPaneKey } from '../agent-session/view/chat-pane-address'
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

function lineOf(...rows: Row[]) {
  const line = selectBotRowLine(
    {
      paused: false,
      rows,
      chatSessionId: 'home',
      links: [SLACK],
      chats: ['side-a', 'side-b'].map((chat) => ({
        paneKey: chatPaneKey(chat),
        title: 'can you compare the two signup forms from last…'
      })),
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

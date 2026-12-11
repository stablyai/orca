import { describe, expect, it } from 'vitest'
import { selectBotRowLine, type BotRowLineInput, type BotRowLineReader } from './bot-row-line'

type Row = { paneKey: string; state: 'working' | 'done'; text: string; at: number }

const read: BotRowLineReader<Row> = {
  paneKey: (row) => row.paneKey,
  subagent: () => false,
  live: (row) => row.state === 'working',
  needsYou: () => false,
  updatedAt: (row) => row.at,
  status: (row) => row.text,
  at: (row) => row.at
}

const SIDE_CHAT = 'side-chat-pane'
const NEW_HOME_AT = 1_000

function line(rows: Row[], clearedAt: number) {
  const input: BotRowLineInput<Row> = {
    paused: false,
    rows,
    chatSessionId: 'new-home',
    links: [],
    chats: [{ paneKey: SIDE_CHAT, title: 'Weekly report' }],
    waits: [],
    clearedAt,
    now: 2_000
  }
  return selectBotRowLine(input, read)
}

describe('selectBotRowLine after a new Home Chat or Clear preview', () => {
  it('no longer says a side chat line that finished before the clear', () => {
    const finished: Row = { paneKey: SIDE_CHAT, state: 'done', text: 'Report sent', at: 900 }

    expect(line([finished], NEW_HOME_AT)).toBeNull()
  })

  it('still says live work and lines that finished after the clear', () => {
    const working: Row = { paneKey: SIDE_CHAT, state: 'working', text: 'Reading mail', at: 900 }
    const newer: Row = { paneKey: SIDE_CHAT, state: 'done', text: 'Report sent', at: 1_500 }

    expect(line([working], NEW_HOME_AT)).toMatchObject({ kind: 'activity', text: 'Reading mail' })
    expect(line([newer], NEW_HOME_AT)).toMatchObject({ kind: 'activity', text: 'Report sent' })
  })
})

import { describe, expect, it } from 'vitest'
import { botRowShowsNeedsYou, selectBotRowLine, type BotRowLineReader } from './bot-row-line'
import { botPreviewSignal } from './bot-collapsed-preview'
import { chatPaneKey } from '../agent-session/view/chat-pane-address'

type Row = { paneKey: string; state: 'working' | 'waiting' }
const read: BotRowLineReader<Row> = {
  paneKey: (row) => row.paneKey,
  subagent: () => false,
  live: () => true,
  needsYou: (row) => row.state === 'waiting',
  updatedAt: () => 1,
  status: () => 'Needs approval',
  at: () => 1
}
const line = (
  rows: Row[],
  extra: { needsYou?: number; pairedServerAsk?: boolean } = {},
  reader: BotRowLineReader<Row> = read
) =>
  selectBotRowLine(
    { paused: false, rows, chatSessionId: 'c', links: [], waits: [], now: 2, ...extra },
    reader
  )
const homeChat = (state: Row['state']): Row => ({ paneKey: chatPaneKey('c'), state })

describe('a bot row needs you exactly when its line asks for the owner', () => {
  it('shows for an asking chat, a paired server prompt, and "N need you"', () => {
    // Home Chat asking, with its status text and without (the line then says it is replying).
    const asking = line([homeChat('waiting')])
    expect(asking?.kind).toBe('activity')
    expect(botRowShowsNeedsYou(false, asking)).toBe(true)
    const replying = line([homeChat('waiting')], {}, { ...read, status: () => null })
    expect(replying?.kind).toBe('replying')
    expect(botRowShowsNeedsYou(false, replying)).toBe(true)
    expect(botRowShowsNeedsYou(false, line([], { pairedServerAsk: true }))).toBe(true)
    expect(botRowShowsNeedsYou(false, line([], { needsYou: 1 }))).toBe(true)
  })

  it('not while the line tells of work, even if another count would say otherwise', () => {
    expect(botRowShowsNeedsYou(false, line([homeChat('working')]))).toBe(false)
    // A published count of 0 wins over a blocked run the line doesn't show as asking.
    expect(
      botRowShowsNeedsYou(false, line([{ paneKey: 'run', state: 'waiting' }], { needsYou: 0 }))
    ).toBe(false)
  })

  it('never for a paused bot or a down host, whose line says only that', () => {
    expect(botRowShowsNeedsYou(false, { kind: 'paused' })).toBe(false)
    expect(botRowShowsNeedsYou(true, line([], { needsYou: 1 }))).toBe(false)
  })
})

describe('a preview signal takes a known Needs you over the status', () => {
  it('only falls back to the status when Needs you is unknown', () => {
    const blocked = { status: 'permission' as const, unread: false, paused: false }
    expect(botPreviewSignal({ ...blocked, attention: false })).not.toBe('attention')
    expect(botPreviewSignal(blocked)).toBe('attention')
    expect(botPreviewSignal({ ...blocked, status: 'inactive', attention: true })).toBe('attention')
  })
})

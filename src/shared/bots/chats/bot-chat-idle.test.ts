import { describe, expect, it } from 'vitest'
import type { BotChatRow } from './bot-chat-row'
import { idleBotChats } from './bot-chat-idle'

const HOUR = 3_600_000
const NOW = 1_000 * HOUR

const row = (id: string, ageHours: number, extra: Partial<BotChatRow> = {}): BotChatRow => ({
  id,
  title: id,
  lastActivityAt: NOW - ageHours * HOUR,
  lastAsked: null,
  lastSaid: null,
  home: false,
  self: false,
  closed: false,
  ...extra
})

describe('idleBotChats', () => {
  it('keeps the chats idle for at least the window, longest idle first', () => {
    const rows = [row('fresh', 1), row('day', 24), row('week', 24 * 7), row('edge', 12)]

    expect(idleBotChats(rows, 12 * HOUR, NOW).map((chat) => chat.id)).toEqual([
      'week',
      'day',
      'edge'
    ])
  })

  it('leaves out a chat whose turn is still open however old its last edge is', () => {
    const rows = [
      row('working', 48, { lastTurn: { state: 'open', at: NOW - 48 * HOUR } }),
      row('quiet', 48)
    ]

    expect(idleBotChats(rows, 24 * HOUR, NOW).map((chat) => chat.id)).toEqual(['quiet'])
  })
})

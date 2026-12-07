import { describe, expect, it } from 'vitest'
import { admitBotBoardOpenArgs, admitBotBoardSnapshot } from './bot-board-snapshot'

const card = {
  key: 'local/pm',
  hostId: 'local',
  botId: 'pm',
  name: 'Project manager',
  avatarSrc: null,
  avatarFallback: 'P',
  lane: 'needsYou',
  unread: false,
  paused: false,
  down: null,
  status: 'permission',
  hostLabel: null,
  groupKeys: [],
  purpose: null,
  prompt: 'Plan the release',
  reply: 'Ready for review?',
  exchangeAt: 1,
  ask: 'Your chat · Waiting for your answer',
  action: null,
  line: { kind: 'activity', place: null, text: 'Ready for review?', at: 1 },
  limit: null,
  lineAt: 1
}

describe('bot board relay payloads', () => {
  it('admits a board unchanged and rejects one whose card breaks the shape', () => {
    const snapshot = { cards: [card], groups: [{ key: 'local/g1', name: 'Release' }] }
    expect(admitBotBoardSnapshot(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot)
    expect(admitBotBoardSnapshot({ ...snapshot, cards: [{ ...card, lane: 'done' }] })).toBeNull()
    expect(admitBotBoardSnapshot({ ...snapshot, cards: [{ ...card, line: 'text' }] })).toBeNull()
    expect(
      admitBotBoardSnapshot({ ...snapshot, cards: Array.from({ length: 501 }, () => card) })
    ).toBeNull()
  })

  it('admits only a host and bot id from the pop-out', () => {
    expect(admitBotBoardOpenArgs({ hostId: 'local', botId: 'pm', extra: 1 })).toEqual({
      hostId: 'local',
      botId: 'pm'
    })
    expect(admitBotBoardOpenArgs({ hostId: 'local', botId: '' })).toBeNull()
    expect(admitBotBoardOpenArgs('local/pm')).toBeNull()
  })
})

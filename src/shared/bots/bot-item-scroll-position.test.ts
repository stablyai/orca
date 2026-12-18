import { describe, expect, it } from 'vitest'
import { botItemActivity } from './bot-item-activity'
import { makeTestBotItem } from './bot-item.test-fixture'
import type { BotItemEvent } from './bot-items'
import {
  normalizeBotItemInitialScrollPosition,
  resolveBotItemInitialScrollTarget
} from './bot-item-scroll-position'

const BOT = { kind: 'bot' as const, botId: 'bot-a', chatId: 'chat-home' }
const OWNER = { kind: 'owner' as const }

describe('bot-item-scroll-position', () => {
  it('normalizes unknown values to bottom and preserves last-reply', () => {
    expect(normalizeBotItemInitialScrollPosition(undefined)).toBe('bottom')
    expect(normalizeBotItemInitialScrollPosition('unexpected')).toBe('bottom')
    expect(normalizeBotItemInitialScrollPosition('last-reply')).toBe('last-reply')
  })

  it('always targets bottom when configured for bottom', () => {
    const item = makeTestBotItem(1)
    const entries = botItemActivity(item, [
      { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Initial update' } },
      { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'Looks good' } },
      { id: 'e3', kind: 'commented', actor: BOT, at: 3, data: { text: 'Follow-up' } }
    ])
    expect(resolveBotItemInitialScrollTarget(entries, 'bottom')).toEqual({ kind: 'bottom' })
  })

  it('targets top under last-reply when the owner has not commented yet', () => {
    const item = makeTestBotItem(1)
    const entries = botItemActivity(item, [
      { id: 'e1', kind: 'made', actor: BOT, at: 1, data: { status: 'working' } },
      { id: 'e2', kind: 'commented', actor: BOT, at: 2, data: { text: 'First update' } }
    ])
    expect(resolveBotItemInitialScrollTarget(entries, 'last-reply')).toEqual({ kind: 'top' })
  })

  it('targets the entry immediately after the last owner comment, including non-comment entries', () => {
    const item = makeTestBotItem(1)
    const events: BotItemEvent[] = [
      { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Earlier' } },
      { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'First reply' } },
      { id: 'e3', kind: 'commented', actor: BOT, at: 3, data: { text: 'Second update' } },
      { id: 'e4', kind: 'commented', actor: OWNER, at: 4, data: { text: 'Last reply' } },
      { id: 'e5', kind: 'status', actor: BOT, at: 5, data: { from: 'working', to: 'needs_you' } },
      { id: 'e6', kind: 'commented', actor: BOT, at: 6, data: { text: 'Unread update' } }
    ]
    const entries = botItemActivity(item, events)
    expect(resolveBotItemInitialScrollTarget(entries, 'last-reply')).toEqual({
      kind: 'entry',
      entryKey: 'e5',
      index: 4
    })
  })

  it('targets bottom when the last owner comment is already the final entry', () => {
    const item = makeTestBotItem(1)
    const entries = botItemActivity(item, [
      { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Update' } },
      { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'Final reply' } }
    ])
    expect(resolveBotItemInitialScrollTarget(entries, 'last-reply')).toEqual({ kind: 'bottom' })
  })
})

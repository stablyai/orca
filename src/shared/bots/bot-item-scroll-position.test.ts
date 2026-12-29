import { describe, expect, it } from 'vitest'
import { botItemActivity } from './items/bot-item-activity'
import { makeTestBotItem } from './items/bot-item.test-fixture'
import type { BotItemEvent } from './items/bot-items'
import {
  isOwnBotItemComment,
  normalizeBotItemInitialScrollPosition,
  resolveBotItemInitialScrollTarget,
  resolveBotItemLastReplyView
} from './bot-item-scroll-position'

const BOT = { kind: 'bot' as const, botId: 'bot-a', chatId: 'chat-home' }
const OWNER = { kind: 'owner' as const }

describe('bot-item-scroll-position', () => {
  it('normalizes unknown values to bottom and preserves last-reply', () => {
    expect(normalizeBotItemInitialScrollPosition(undefined)).toBe('bottom')
    expect(normalizeBotItemInitialScrollPosition('unexpected')).toBe('bottom')
    expect(normalizeBotItemInitialScrollPosition('last-reply')).toBe('last-reply')
  })

  it('always targets bottom with no fold cut when configured for bottom', () => {
    const item = makeTestBotItem(1)
    const entries = botItemActivity(item, [
      { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Initial update' } },
      { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'Looks good' } },
      { id: 'e3', kind: 'commented', actor: BOT, at: 3, data: { text: 'Follow-up' } }
    ])
    expect(resolveBotItemLastReplyView(entries, 'bottom')).toEqual({
      foldCutIndex: 0,
      scrollTarget: { kind: 'bottom' },
      expandFromIndex: null
    })
    expect(resolveBotItemInitialScrollTarget(entries, 'bottom')).toEqual({ kind: 'bottom' })
  })

  it('targets top with no fold when the viewer has not commented yet', () => {
    const item = makeTestBotItem(1)
    const entries = botItemActivity(item, [
      { id: 'e1', kind: 'made', actor: BOT, at: 1, data: { status: 'working' } },
      { id: 'e2', kind: 'commented', actor: BOT, at: 2, data: { text: 'First update' } }
    ])
    expect(resolveBotItemLastReplyView(entries, 'last-reply')).toEqual({
      foldCutIndex: 0,
      scrollTarget: { kind: 'top' },
      expandFromIndex: 0
    })
  })

  it('folds through the last owner comment and opens from the entry right after it, ignoring owner non-comments', () => {
    const item = makeTestBotItem(1)
    const events: BotItemEvent[] = [
      { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Earlier' } },
      { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'First reply' } },
      { id: 'e3', kind: 'commented', actor: BOT, at: 3, data: { text: 'Second update' } },
      { id: 'e4', kind: 'commented', actor: OWNER, at: 4, data: { text: 'Last reply' } },
      { id: 'e5', kind: 'status', actor: OWNER, at: 5, data: { from: 'working', to: 'needs_you' } },
      { id: 'e6', kind: 'snoozed', actor: OWNER, at: 6, data: { until: 100 } },
      { id: 'e7', kind: 'edited', actor: OWNER, at: 7, data: { field: 'title' } },
      { id: 'e8', kind: 'linked', actor: OWNER, at: 8, data: { ref: 'pr-1', kind: 'pr' } },
      { id: 'e9', kind: 'commented', actor: BOT, at: 9, data: { text: 'Unread update' } }
    ]
    const entries = botItemActivity(item, events)
    expect(resolveBotItemLastReplyView(entries, 'last-reply')).toEqual({
      foldCutIndex: 4,
      scrollTarget: { kind: 'entry', entryKey: 'e5', index: 4 },
      expandFromIndex: 4
    })
  })

  it('folds before the final owner comment while keeping that reply visible and targeting bottom', () => {
    const item = makeTestBotItem(1)
    const entries = botItemActivity(item, [
      { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Update' } },
      { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'Final reply' } }
    ])
    expect(resolveBotItemLastReplyView(entries, 'last-reply')).toEqual({
      foldCutIndex: 1,
      scrollTarget: { kind: 'bottom' },
      expandFromIndex: 1
    })
  })

  it('matches only the viewing account on shared bots when identifying own replies', () => {
    const item = makeTestBotItem(1)
    const entries = botItemActivity(item, [
      {
        id: 'e1',
        kind: 'commented',
        actor: { kind: 'owner', person: { accountId: 'acc-self', name: 'Me' } },
        at: 1,
        data: { text: 'My reply' }
      },
      { id: 'e2', kind: 'commented', actor: BOT, at: 2, data: { text: 'Bot update' } },
      {
        id: 'e3',
        kind: 'commented',
        actor: { kind: 'owner', person: { accountId: 'acc-other', name: 'Teammate' } },
        at: 3,
        data: { text: 'Teammate reply' }
      },
      { id: 'e4', kind: 'commented', actor: OWNER, at: 4, data: { text: 'Unattributed owner' } }
    ])
    const sharedViewer = {
      shareViewer: { accountId: 'acc-self', ownerName: 'Owner', teammates: [] }
    }
    expect(entries.map((entry) => isOwnBotItemComment(entry, sharedViewer))).toEqual([
      true,
      false,
      false,
      false
    ])
    expect(resolveBotItemLastReplyView(entries, 'last-reply', sharedViewer)).toEqual({
      foldCutIndex: 1,
      scrollTarget: { kind: 'entry', entryKey: 'e2', index: 1 },
      expandFromIndex: 1
    })
    expect(isOwnBotItemComment(entries[2]!, undefined)).toBe(false)
    expect(isOwnBotItemComment(entries[0]!, { viewerAccountId: 'acc-self' })).toBe(true)

    const pairedViewer = { viewerAccountId: 'acc-self', isPairedViewer: true }
    expect(entries.map((entry) => isOwnBotItemComment(entry, pairedViewer))).toEqual([
      true,
      false,
      false,
      false
    ])
    expect(resolveBotItemLastReplyView(entries, 'last-reply', pairedViewer)).toEqual({
      foldCutIndex: 1,
      scrollTarget: { kind: 'entry', entryKey: 'e2', index: 1 },
      expandFromIndex: 1
    })
    expect(isOwnBotItemComment(entries[3]!, { isPairedViewer: true })).toBe(false)
    expect(isOwnBotItemComment(entries[3]!, undefined)).toBe(true)
  })

  it('handles empty entries and a single owner comment cleanly', () => {
    expect(resolveBotItemLastReplyView([], 'last-reply')).toEqual({
      foldCutIndex: 0,
      scrollTarget: { kind: 'top' },
      expandFromIndex: 0
    })
    const item = makeTestBotItem(1)
    const singleOwner = botItemActivity(item, [
      { id: 'e1', kind: 'commented', actor: OWNER, at: 1, data: { text: 'Only owner comment' } }
    ])
    expect(resolveBotItemLastReplyView(singleOwner, 'last-reply')).toEqual({
      foldCutIndex: 0,
      scrollTarget: { kind: 'bottom' },
      expandFromIndex: 0
    })
  })
})

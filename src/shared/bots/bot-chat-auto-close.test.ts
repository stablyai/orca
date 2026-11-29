import { describe, expect, it } from 'vitest'
import {
  botChatAutoCloseHolds,
  botChatItemStamp,
  readBotChatAutoCloseView
} from './bot-chat-auto-close'

const counting = { phase: 'counting', closesAt: 5 } as const

describe('botChatAutoCloseHolds', () => {
  it('holds a counting or paused chat in front of a focused window', () => {
    for (const view of [counting, { phase: 'held' } as const]) {
      expect(botChatAutoCloseHolds({ view, viewKnown: true, visible: true, focused: true })).toBe(
        true
      )
    }
  })

  it('holds a chat in front of a focused window whose host could not be read', () => {
    expect(
      botChatAutoCloseHolds({ view: null, viewKnown: false, visible: true, focused: true })
    ).toBe(true)
  })

  it('lets a chat count down behind another tab or an unfocused window', () => {
    expect(
      botChatAutoCloseHolds({ view: counting, viewKnown: true, visible: false, focused: true })
    ).toBe(false)
    expect(
      botChatAutoCloseHolds({ view: counting, viewKnown: true, visible: true, focused: false })
    ).toBe(false)
  })

  it('holds nothing when the host says nothing counts down or the chat was kept open', () => {
    for (const view of [null, { phase: 'kept' } as const]) {
      expect(botChatAutoCloseHolds({ view, viewKnown: true, visible: true, focused: true })).toBe(
        false
      )
    }
  })
})

describe('botChatItemStamp', () => {
  it('changes when an item is added, reopened or closed again', () => {
    const items = { total: 2, open: 0, lastClosedAt: 10, closeSum: 15 }
    const base = botChatItemStamp(items)
    expect(botChatItemStamp({ ...items, total: 3 })).not.toBe(base)
    expect(botChatItemStamp({ ...items, open: 1 })).not.toBe(base)
    expect(botChatItemStamp({ ...items, lastClosedAt: 11 })).not.toBe(base)
    expect(botChatItemStamp({ ...items })).toBe(base)
  })

  it('tells apart two sets with the same count and latest close', () => {
    const items = { total: 2, open: 0, lastClosedAt: 10, closeSum: 15 }
    expect(botChatItemStamp({ ...items, closeSum: 18 })).not.toBe(botChatItemStamp(items))
  })
})

describe('readBotChatAutoCloseView', () => {
  it('reads what a host sends and treats anything else as no countdown', () => {
    expect(readBotChatAutoCloseView(counting)).toEqual(counting)
    expect(readBotChatAutoCloseView({ phase: 'held' })).toEqual({ phase: 'held' })
    expect(readBotChatAutoCloseView({ phase: 'counting' })).toBeNull()
    expect(readBotChatAutoCloseView({ phase: 'later' })).toBeNull()
    expect(readBotChatAutoCloseView(null)).toBeNull()
  })
})

import { describe, expect, it } from 'vitest'
import { botChatAutoClose, botChatIdleStopMs, parseChatIdleShutdown } from './bot-chat-lifecycle'

describe('botChatAutoClose', () => {
  it('closes finished chats unless the bot turned it off', () => {
    expect(botChatAutoClose({})).toBe('on-item-done')
    expect(botChatAutoClose({ chatAutoClose: 'on-item-done' })).toBe('on-item-done')
    expect(botChatAutoClose({ chatAutoClose: 'off' })).toBe('off')
  })
})

describe('botChatIdleStopMs', () => {
  it('follows the global window until the bot names its own', () => {
    expect(botChatIdleStopMs({})).toBeUndefined()
  })

  it('reads minutes as milliseconds and 0 as never', () => {
    expect(botChatIdleStopMs({ chatIdleStopMinutes: 10 })).toBe(600_000)
    expect(botChatIdleStopMs({ chatIdleStopMinutes: 0 })).toBeNull()
  })
})

describe('parseChatIdleShutdown', () => {
  it('takes minutes, off, or default', () => {
    expect(parseChatIdleShutdown('45')).toBe(45)
    expect(parseChatIdleShutdown('off')).toBe(0)
    expect(parseChatIdleShutdown('default')).toBeNull()
  })

  it('refuses anything else', () => {
    for (const bad of ['', 'soon', '-5', '1.5', '600000']) {
      expect(() => parseChatIdleShutdown(bad)).toThrow(/minutes/)
    }
  })
})

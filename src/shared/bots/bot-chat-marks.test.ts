import { describe, expect, it } from 'vitest'
import {
  BOT_CHAT_MARKS_MAX,
  botChatMarkKey,
  normalizeBotChatMarks,
  orderBotChats,
  withBotChatMark,
  type BotChatTreeChat
} from './bot-chat-tree'
import { botChatListView } from './bot-chat-tree-view'

function chat(chatId: string, overrides: Partial<BotChatTreeChat> = {}): BotChatTreeChat {
  return {
    chatId,
    title: chatId,
    origin: 'side',
    live: 'idle',
    lastActiveAt: 1,
    unread: false,
    closed: false,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0,
    ...overrides
  }
}

const ids = (chats: readonly BotChatTreeChat[]): string[] => chats.map((entry) => entry.chatId)

describe('bot chat marks', () => {
  it('keys a chat by host, bot and chat', () => {
    expect(botChatMarkKey('local', 'bot-1', 'chat-1')).toBe('local\u0000bot-1\u0000chat-1')
  })

  it('marks and clears one chat, newest last, capped', () => {
    let marks = withBotChatMark({}, 'a', true)
    marks = withBotChatMark(marks, 'b', true)
    expect(Object.keys(marks)).toEqual(['a', 'b'])
    marks = withBotChatMark(marks, 'a', false)
    expect(marks).toEqual({ b: true })
    marks = withBotChatMark(marks, 'a', true)
    expect(Object.keys(marks)).toEqual(['b', 'a'])
    for (let index = 0; index <= BOT_CHAT_MARKS_MAX; index += 1) {
      marks = withBotChatMark(marks, `chat-${index}`, true)
    }
    // The oldest marks go first: b, a and chat-0 fall past the cap.
    expect(Object.keys(marks)).toHaveLength(BOT_CHAT_MARKS_MAX)
    expect(marks.b).toBeUndefined()
    expect(marks['chat-0']).toBeUndefined()
    expect(marks['chat-1']).toBe(true)
    expect(marks[`chat-${BOT_CHAT_MARKS_MAX}`]).toBe(true)
  })

  it('normalizes persisted marks, dropping anything but true', () => {
    expect(normalizeBotChatMarks(null)).toEqual({})
    expect(normalizeBotChatMarks([true])).toEqual({})
    expect(normalizeBotChatMarks({ a: true, b: false, c: 1, d: 'true' })).toEqual({ a: true })
  })
})

describe('ordering marked chats', () => {
  it('puts marked chats after an open Home and ahead of waiting or replying chats', () => {
    const chats = [
      chat('home', { origin: 'home', lastActiveAt: 1 }),
      chat('waiting', { live: 'needs-you', lastActiveAt: 100 }),
      chat('replying', { live: 'replying', lastActiveAt: 90 }),
      chat('idle', { lastActiveAt: 80 }),
      chat('marked', { lastActiveAt: 10 }),
      chat('closed', { closed: true, lastActiveAt: 200 })
    ]
    const marked = (chatId: string): boolean => chatId === 'marked'
    expect(ids(orderBotChats(chats, marked))).toEqual([
      'home',
      'marked',
      'waiting',
      'replying',
      'idle',
      'closed'
    ])
    expect(ids(orderBotChats(chats))).toEqual([
      'home',
      'waiting',
      'replying',
      'idle',
      'marked',
      'closed'
    ])
  })
})

describe('the Chats tab page', () => {
  it('keeps every marked chat shown, past the page size', () => {
    const marked = Array.from({ length: 10 }, (_, index) => chat(`marked-${index}`))
    const rest = Array.from({ length: 12 }, (_, index) => chat(`rest-${index}`))
    const isMarked = (chatId: string): boolean => chatId.startsWith('marked-')
    const view = botChatListView([...marked, ...rest], {
      steps: 0,
      query: '',
      search: null,
      isMarked
    })
    expect(ids(view.found.map((hit) => hit.chat))).toEqual([
      ...ids(marked),
      ...ids(rest.slice(0, 8))
    ])
    expect(view.older).toBe(4)
  })
})

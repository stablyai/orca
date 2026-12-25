import { expect, it } from 'vitest'
import { orderBotChats, type BotChatTreeChat } from '../bot-chat-tree'

const chat = (chatId: string, over: Partial<BotChatTreeChat>): BotChatTreeChat => ({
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
  ...over
})

it('lists what is going before newer idle chats, and closed chats last', () => {
  const chats = [
    chat('closed-newest', { closed: true, runningTotal: 1, lastActiveAt: 9 }),
    chat('idle-new', { lastActiveAt: 8 }),
    chat('worker-old', { runningTotal: 1, lastActiveAt: 2 }),
    chat('replying', { live: 'replying', lastActiveAt: 3 }),
    chat('needs-you', { live: 'needs-you' }),
    chat('home', { origin: 'home' })
  ]
  expect(orderBotChats(chats).map((entry) => entry.chatId)).toEqual([
    'home',
    'needs-you',
    'replying',
    'worker-old',
    'idle-new',
    'closed-newest'
  ])
})

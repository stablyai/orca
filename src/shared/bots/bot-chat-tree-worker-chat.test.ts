import { describe, expect, it } from 'vitest'
import {
  buildBotChatTree,
  type BotChatFacts,
  type BotChatTreeDispatch,
  type BotChatTreePlaced
} from './bot-chat-tree-model'

const facts = (chatId: string, extra: Partial<BotChatFacts> = {}): BotChatFacts => ({
  chatId,
  title: chatId,
  origin: 'side',
  live: 'idle',
  lastActiveAt: 1,
  unread: false,
  closed: false,
  ...extra
})

const placedWorker = (workerSessionId: string, chatId: string): BotChatTreePlaced => {
  const dispatch: BotChatTreeDispatch = {
    id: `dispatch-${workerSessionId}`,
    chatId,
    settled: false,
    failed: false,
    at: 2,
    worktreeId: 'wt',
    workerSessionId
  }
  return { dispatch, chatId }
}

describe('buildBotChatTree', () => {
  it('lists a dispatched worker chat only as its parent chat worker', () => {
    const tree = buildBotChatTree({
      chats: [facts('home', { origin: 'home' }), facts('parent'), facts('worker')],
      placed: [placedWorker('worker', 'parent')],
      workers: new Map()
    })

    expect(tree.chats.map((chat) => chat.chatId)).toEqual(['home', 'parent'])
    expect(tree.chats.find((chat) => chat.chatId === 'parent')?.runningTotal).toBe(1)
    expect(tree.chats.find((chat) => chat.chatId === 'parent')?.running[0]?.dispatchId).toBe(
      'dispatch-worker'
    )
  })

  it('keeps a chat that is not any dispatch worker', () => {
    const tree = buildBotChatTree({
      chats: [facts('home', { origin: 'home' }), facts('parent'), facts('side')],
      placed: [placedWorker('worker', 'parent')],
      workers: new Map()
    })

    expect(tree.chats.map((chat) => chat.chatId)).toEqual(['home', 'parent', 'side'])
  })
})

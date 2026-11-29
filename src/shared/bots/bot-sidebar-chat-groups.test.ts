import { describe, expect, it } from 'vitest'
import type { BotChatTreeChat } from './bot-chat-tree'
import { groupBotWorkspacesByChat } from './bot-sidebar-chat-groups'

function chat(chatId: string, extra: Partial<BotChatTreeChat> = {}): BotChatTreeChat {
  return {
    chatId,
    title: chatId,
    origin: 'side',
    live: 'idle',
    lastActiveAt: 1,
    unread: false,
    closed: false,
    tab: true,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0,
    ...extra
  }
}

describe('groupBotWorkspacesByChat', () => {
  it('lists a chat Orca closed after every open chat, whatever order the read came in', () => {
    const groups = groupBotWorkspacesByChat(
      [
        chat('closed-by-orca', { closed: true, tab: false, autoClosedAt: 50 }),
        chat('open-side'),
        chat('home', { origin: 'home' })
      ],
      [],
      {},
      10
    )
    expect(groups.map((group) => group.chat.chatId)).toEqual([
      'home',
      'open-side',
      'closed-by-orca'
    ])
  })
})

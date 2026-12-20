// A pinned chat lists without a tab, sits right under Home, never folds as older, and a host's
// malformed pin drops the field, not the chat.
import { describe, expect, it } from 'vitest'
import type { BotChatTreeChat } from './bot-chat-tree'
import { BotChatTreeReadSchema } from './bot-chat-tree-schema'
import { botSidebarListedChats, groupBotWorkspacesByChat } from './bot-sidebar-chat-groups'
import { botSidebarChatFoldTimes } from './bot-sidebar-older-chats'

const DAY = 24 * 3_600_000

function chat(chatId: string, extra: Partial<BotChatTreeChat> = {}): BotChatTreeChat {
  return {
    chatId,
    title: chatId,
    origin: 'side',
    live: 'idle',
    lastActiveAt: DAY,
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

const CHATS = [
  chat('home', { origin: 'home', tab: false }),
  chat('tabbed'),
  chat('pinned-tabless', { tab: false, pinned: true }),
  chat('tabless', { tab: false }),
  chat('pinned-tabbed', { pinned: true }),
  chat('pinned-closed', { tab: false, pinned: true, closed: true })
]

describe('pinned sidebar chats', () => {
  it('list without a tab, unless closed, right under Home in the panel’s order', () => {
    expect(botSidebarListedChats(CHATS).map((entry) => entry.chatId)).toEqual([
      'home',
      'tabbed',
      'pinned-tabless',
      'pinned-tabbed'
    ])
    expect(groupBotWorkspacesByChat(CHATS, [], {}).map((group) => group.chat.chatId)).toEqual([
      'home',
      'pinned-tabless',
      'pinned-tabbed',
      'tabbed'
    ])
  })

  it('never fold as older', () => {
    const times = botSidebarChatFoldTimes(botSidebarListedChats(CHATS), {
      focusedAt: new Map(),
      heldSessionIds: new Set(),
      heldLineIds: new Set(),
      readChats: CHATS,
      workspaces: [],
      workspaceChats: {},
      childrenOf: () => [],
      identityOf: (line: { id: string }) => line.id
    })
    expect(times.get('pinned-tabless')).toBe(Number.POSITIVE_INFINITY)
    expect(times.get('pinned-tabbed')).toBe(Number.POSITIVE_INFINITY)
    expect(times.get('tabbed')).toBe(2 * DAY)
  })

  it('reads a host’s pin and empty marks, dropping only a malformed one', () => {
    const read = BotChatTreeReadSchema.parse({
      chats: [
        chat('pinned', { pinned: true, empty: true }),
        { ...chat('odd'), pinned: 'yes', empty: 1 },
        chat('older-host')
      ],
      workspaceChats: {}
    })
    expect(read.chats.map((entry) => [entry.chatId, entry.pinned, entry.empty])).toEqual([
      ['pinned', true, true],
      ['odd', undefined, undefined],
      ['older-host', undefined, undefined]
    ])
  })
})

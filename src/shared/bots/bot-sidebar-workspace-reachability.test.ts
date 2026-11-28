import { expect, it } from 'vitest'
import type { BotChatTreeChat } from './bot-chat-tree'
import { buildBotSidebarTree } from './bot-sidebar-tree'

it('keeps idle workspaces from a closed chat reachable after they lose focus', () => {
  const home: BotChatTreeChat = {
    chatId: 'home',
    title: 'Home',
    origin: 'home',
    live: 'idle',
    lastActiveAt: 0,
    unread: false,
    closed: false,
    tab: true,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  }
  const closed: BotChatTreeChat = {
    ...home,
    chatId: 'closed',
    origin: 'side',
    closed: true,
    tab: false,
    running: [
      { key: 'worker', title: 'Live worker', state: 'running', startedAt: 1, worktreeId: 'live' }
    ],
    runningTotal: 1
  }
  const idleIds = Array.from({ length: 13 }, (_, index) => `idle-${index + 1}`)
  const ungroupedIds = [...idleIds, 'live']
  const workspaces = [...ungroupedIds, 'under-home'].map((id) => ({ id }))
  const tree = (activeLineId: string | null, straySteps = 0) =>
    buildBotSidebarTree({
      chats: [home, closed],
      workspaces,
      workspaceChats: Object.fromEntries(ungroupedIds.map((id) => [id, closed.chatId])),
      foldOf: () => 'open',
      stepsOf: () => 0,
      activeLine: workspaces.find((line) => line.id === activeLineId),
      straySteps
    })

  const focused = tree('idle-5')
  expect(focused.stray.map(({ id }) => id)).toEqual(['live', 'idle-1', 'idle-2', 'idle-5'])
  expect(focused.strayPaging?.remaining).toBe(10)
  expect(tree('idle-5', 1).stray).toHaveLength(focused.stray.length + 8)

  const unfocused = tree(null)
  expect(unfocused.stray.map(({ id }) => id)).toEqual(['live', 'idle-1', 'idle-2'])
  expect(unfocused.strayPaging?.remaining).toBe(11)
  expect(unfocused.chats[0].lines).toEqual([{ id: 'under-home' }])

  const expanded = tree(null, 2)
  expect(expanded.stray.map(({ id }) => id)).toEqual(['live', ...idleIds])
  expect(expanded.strayPaging).toBeNull()
})

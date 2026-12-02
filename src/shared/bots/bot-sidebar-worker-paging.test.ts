import { describe, expect, it } from 'vitest'
import type { BotChatTreeChat } from './bot-chat-tree'
import { buildBotSidebarTree } from './bot-sidebar-tree'

const chat: BotChatTreeChat = {
  chatId: 'chat',
  title: 'chat',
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
  failedTotal: 0
}

/** A chat's finished workspaces under it after `steps` "Show more" steps (two show, then 8 a step). */
function workers(count: number, steps = 0) {
  const workspaces = Array.from({ length: count }, (_, i) => ({ id: `w${i}` }))
  const view = buildBotSidebarTree({
    chats: [chat],
    workspaces,
    workspaceChats: Object.fromEntries(workspaces.map((line) => [line.id, 'chat'])),
    foldOf: () => 'open',
    stepsOf: () => steps,
    activeLineId: null
  }).chats[0]
  return { lines: view.lines.length, paging: view.paging }
}

describe("a chat's workers in the sidebar", () => {
  it('shows a worker rather than "Show 1 more worker"', () => {
    expect(workers(3)).toEqual({ lines: 3, paging: null })
    expect(workers(4)).toEqual({ lines: 2, paging: { remaining: 2, label: 'count' } })
    // The step keeps its "Show 8 more workers" label, and shows the ninth rather than leave it.
    expect(workers(11)).toEqual({ lines: 2, paging: { remaining: 9, label: 'step' } })
    expect(workers(11, 1)).toEqual({ lines: 11, paging: null })
    expect(workers(10)).toEqual({ lines: 2, paging: { remaining: 8, label: 'count' } })
    expect(workers(12)).toEqual({ lines: 2, paging: { remaining: 10, label: 'step' } })
  })
})

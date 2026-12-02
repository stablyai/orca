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
function workers(count: number, steps = 0, activeLineId: string | null = null) {
  const workspaces = Array.from({ length: count }, (_, i) => ({ id: `w${i}` }))
  const view = buildBotSidebarTree({
    chats: [chat],
    workspaces,
    workspaceChats: Object.fromEntries(workspaces.map((line) => [line.id, 'chat'])),
    foldOf: () => 'open',
    stepsOf: () => steps,
    activeLine: workspaces.find((line) => line.id === activeLineId)
  }).chats[0]
  return { lines: view.lines.length, paging: view.paging }
}

describe("a chat's workers in the sidebar", () => {
  it('names the lines its next step adds', () => {
    expect(workers(3)).toEqual({ lines: 3, paging: null })
    expect(workers(4)).toEqual({ lines: 2, paging: { count: 2 } })
    expect(workers(10)).toEqual({ lines: 2, paging: { count: 8 } })
    // A step that would leave one line hidden shows it too.
    expect(workers(11)).toEqual({ lines: 2, paging: { count: 9 } })
    expect(workers(11, 1)).toEqual({ lines: 11, paging: null })
    expect(workers(12)).toEqual({ lines: 2, paging: { count: 8 } })
    // The open line kept past the cap already shows, so the step adds one fewer.
    expect(workers(12, 0, 'w8')).toEqual({ lines: 3, paging: { count: 7 } })
    expect(workers(12, 1, 'w8')).toEqual({ lines: 10, paging: { count: 2 } })
  })
})

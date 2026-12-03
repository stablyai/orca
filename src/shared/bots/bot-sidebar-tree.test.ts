import { describe, expect, it } from 'vitest'
import type { BotChatTreeChat, BotChatTreeWorker } from './bot-chat-tree'
import { buildBotSidebarTree } from './bot-sidebar-tree'

const running = (worktreeId: string): BotChatTreeWorker => ({
  key: worktreeId,
  title: worktreeId,
  state: 'running',
  startedAt: 1,
  worktreeId
})

function chat(chatId: string, tab: boolean, workers: string[]): BotChatTreeChat {
  return {
    chatId,
    title: chatId,
    origin: 'side',
    live: 'idle',
    lastActiveAt: 1,
    unread: false,
    closed: false,
    tab,
    running: workers.map(running),
    runningTotal: workers.length,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  }
}

// 'greeting' has a tab here; 'elsewhere' has none (the other person's chat), yet its workers run.
const CHATS = [chat('greeting', true, ['mine']), chat('elsewhere', false, ['theirs-1', 'theirs-2'])]
const WORKSPACE_CHATS = { mine: 'greeting', 'theirs-1': 'elsewhere', 'theirs-2': 'elsewhere' }
const WORKSPACES = [{ id: 'theirs-1' }, { id: 'mine' }, { id: 'theirs-2' }]

describe('buildBotSidebarTree', () => {
  it('keeps workers from an unlisted chat out of the listed chat group', () => {
    const view = buildBotSidebarTree({
      chats: CHATS,
      workspaces: WORKSPACES,
      workspaceChats: WORKSPACE_CHATS,
      foldOf: () => 'open',
      stepsOf: () => 0
    })
    expect(view.chats.map((c) => [c.chat.chatId, c.lines.map((l) => l.id)])).toEqual([
      ['greeting', ['mine']]
    ])
    expect(view.unmatchedWorkspaces.map((line) => line.id)).toEqual(['theirs-1', 'theirs-2'])
  })
})

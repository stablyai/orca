// Guards one count for a chat's open row, its folded line and the sidebar's folded chat, stops included.
import { describe, expect, it } from 'vitest'
import {
  chatFoldCounts,
  chatFoldSummary,
  chatLiveCounts,
  chatTreeWorkerWorkspaces,
  type BotChatTreeChat,
  type BotChatTreeWorker
} from './bot-chat-tree'
import { buildBotSidebarTree } from './bot-sidebar-tree'

function chat(chatId: string, patch: Partial<BotChatTreeChat> = {}): BotChatTreeChat {
  return {
    chatId,
    title: chatId,
    origin: 'side',
    live: 'idle',
    lastActiveAt: 0,
    unread: false,
    closed: false,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0,
    ...patch
  }
}

const worker = (
  key: string,
  state: BotChatTreeWorker['state'],
  worktreeId?: string
): BotChatTreeWorker => ({ key, title: key, state, startedAt: 1, worktreeId })

describe('chatLiveCounts', () => {
  it('counts a stopped worker as stopped, not running; finished and unreachable ones too', () => {
    const stopped = new Set(['w-run', 'w-ask', 'w-gone', 'w-done'])
    const c = chat('c', {
      running: [
        worker('ask', 'needs-you', 'w-ask'),
        worker('run', 'running', 'w-run'),
        worker('gone', 'unreachable', 'w-gone'),
        worker('other', 'running', 'w-other')
      ],
      runningTotal: 4,
      finished: [worker('done', 'done', 'w-done')]
    })
    // Asking still waits; the unreachable one is stopped, not taken from running twice.
    expect(chatLiveCounts(c, stopped)).toEqual({ waiting: 1, stopped: 3, running: 1 })
    expect(chatFoldCounts(c, stopped)).toEqual(chatLiveCounts(c, stopped))
    expect(chatFoldCounts(c)).toEqual({ waiting: 1, stopped: 0, running: 2 })
  })

  it('never counts running below zero, and folds a chat with only a stopped worker', () => {
    const stopped = new Set(['w-a', 'w-b'])
    const running = [worker('a', 'running', 'w-a'), worker('b', 'running', 'w-b')]
    // A stale total smaller than its listed page.
    expect(chatLiveCounts(chat('c', { running, runningTotal: 1 }), stopped)).toEqual({
      waiting: 0,
      stopped: 2,
      running: 0
    })
    const finished = [worker('done', 'done', 'w-a')]
    expect(chatFoldCounts(chat('c', { finished, finishedTotal: 1 }), stopped)).toEqual({
      waiting: 0,
      stopped: 1,
      running: 0
    })
    expect(chatFoldCounts(chat('idle'))).toBeNull()
  })

  it("lists every worker's workspace once, finished ones too", () => {
    const chats = [
      chat('a', { running: [worker('x', 'running', 'w1'), worker('y', 'running')] }),
      chat('b', { finished: [worker('z', 'done', 'w2'), worker('q', 'done', 'w1')] })
    ]
    expect(chatTreeWorkerWorkspaces(chats)).toEqual(['w1', 'w2'])
  })

  it('says needs you first, then stopped, then running, dropping a zero', () => {
    const t = (key: string, fallback: string, values?: Record<string, unknown>): string =>
      `${key}:${fallback.replace('{{count}}', String(values?.count))}`
    expect(chatFoldSummary(t, { waiting: 1, stopped: 1, running: 3 })).toBe(
      'bots.chats.needsYouCount:1 needs you · bots.usageLimit.stoppedCount:1 stopped · bots.chats.runningCount:3 running'
    )
    expect(chatFoldSummary(t, { waiting: 0, stopped: 0, running: 2 })).toBe(
      'bots.chats.runningCount:2 running'
    )
  })

  it("counts a sidebar folded chat's stopped workers; an open one shows its time", () => {
    const home = chat('home', {
      origin: 'home',
      lastActiveAt: 5,
      running: [
        worker('w0', 'needs-you', 'w0'),
        worker('w1', 'running', 'w1'),
        worker('w2', 'running', 'w2')
      ],
      runningTotal: 3
    })
    const only = chat('only', {
      tab: true,
      running: [worker('w3', 'running', 'w3')],
      runningTotal: 1
    })
    const stoppedWorkspaces = new Set(['w2', 'w3'])
    const build = (chats: BotChatTreeChat[], folds: Record<string, 'open'> = {}) =>
      buildBotSidebarTree({
        chats,
        workspaces: ['w0', 'w1', 'w2', 'w3'].map((id) => ({ id })),
        workspaceChats: { w3: 'only' },
        foldOf: (chatId) => folds[chatId],
        stepsOf: () => 0,
        activeLineId: null,
        stoppedWorkspaces
      })
    expect(build([home, only]).chats.map((view) => view.trailing)).toEqual([
      { kind: 'summary', counts: { waiting: 1, stopped: 1, running: 1 } },
      { kind: 'summary', counts: { waiting: 0, stopped: 1, running: 0 } }
    ])
    expect(build([home], { home: 'open' }).chats[0]?.trailing).toEqual({ kind: 'time', at: 5 })
  })
})

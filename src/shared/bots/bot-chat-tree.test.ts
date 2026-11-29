import { describe, expect, it } from 'vitest'
import {
  chatFoldCounts,
  chatFoldSummary,
  chatLiveCounts,
  chatTreeWorkerWorkspaces,
  normalizeBotChatFolds,
  orderBotChats,
  withBotChatFold,
  type BotChatTreeChat
} from './bot-chat-tree'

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

describe('orderBotChats', () => {
  it('pins Home, then waiting on the owner, replying, newest, and closed last', () => {
    const ordered = orderBotChats([
      chat('closed', { closed: true, lastActiveAt: 900 }),
      chat('newest', { lastActiveAt: 800 }),
      chat('older', { lastActiveAt: 100 }),
      chat('running', {
        lastActiveAt: 50,
        runningTotal: 1,
        running: [{ key: 'w1', title: 'w', state: 'running', startedAt: 1 }]
      }),
      chat('replying', { live: 'replying', lastActiveAt: 40 }),
      chat('worker-needs-you', {
        lastActiveAt: 20,
        runningTotal: 1,
        running: [{ key: 'w2', title: 'w', state: 'needs-you', startedAt: 1 }]
      }),
      chat('needs-you', { live: 'needs-you', lastActiveAt: 30 }),
      chat('home', { origin: 'home', lastActiveAt: 10 })
    ])
    expect(ordered.map((row) => row.chatId)).toEqual([
      'home',
      'needs-you',
      'worker-needs-you',
      'replying',
      'newest',
      'older',
      'running',
      'closed'
    ])
  })
})

describe('chatFoldSummary', () => {
  const worker = (
    key: string,
    state: 'running' | 'needs-you' | 'unreachable' | 'done',
    worktreeId?: string
  ) => ({ key, title: key, state, startedAt: 1, worktreeId })

  it('counts waiting and running workers, and none while nothing runs', () => {
    const running = [worker('a', 'needs-you'), worker('b', 'running'), worker('c', 'unreachable')]
    expect(chatFoldCounts(chat('c', { running, runningTotal: 4 }))).toEqual({
      waiting: 1,
      stopped: 0,
      running: 2
    })
    expect(chatFoldCounts(chat('idle'))).toBeNull()
  })

  it('counts a worker stopped on its limit as stopped, not running, as the open row does', () => {
    const stoppedWorkspaces = new Set(['w-run', 'w-ask', 'w-gone', 'w-done'])
    const running = [
      worker('ask', 'needs-you', 'w-ask'),
      worker('run', 'running', 'w-run'),
      worker('gone', 'unreachable', 'w-gone'),
      worker('other', 'running', 'w-other')
    ]
    const finished = [worker('done', 'done', 'w-done')]
    const counts = chatLiveCounts(
      chat('c', { running, runningTotal: 4, finished }),
      stoppedWorkspaces
    )
    // Asking still waits; the unreachable one is stopped, not taken from running twice; finished counts.
    expect(counts).toEqual({ waiting: 1, stopped: 3, running: 1 })
    expect(
      chatFoldCounts(chat('c', { running, runningTotal: 4, finished }), stoppedWorkspaces)
    ).toEqual(counts)
  })

  it('never counts running below zero, and folds a chat with only a stopped worker', () => {
    const running = [worker('a', 'running', 'w-a'), worker('b', 'running', 'w-b')]
    const stopped = new Set(['w-a', 'w-b'])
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
  })

  it("lists every worker's workspace once, finished ones too", () => {
    const chats = [
      chat('a', { running: [worker('x', 'running', 'w1'), worker('y', 'running')] }),
      chat('b', { finished: [worker('z', 'done', 'w2'), worker('q', 'done', 'w1')] })
    ]
    expect(chatTreeWorkerWorkspaces(chats)).toEqual(['w1', 'w2'])
  })

  it("says the counts through the reader's translations, waiting first, dropping a zero", () => {
    const t = (key: string, fallback: string, values?: Record<string, unknown>): string =>
      `${key}:${fallback.replace('{{count}}', String(values?.count))}`
    expect(chatFoldSummary(t, { waiting: 1, stopped: 1, running: 3 })).toBe(
      'bots.chats.waitingCount:1 waiting · bots.usageLimit.stoppedCount:1 stopped · bots.chats.runningCount:3 running'
    )
    expect(chatFoldSummary(t, { waiting: 0, stopped: 0, running: 2 })).toBe(
      'bots.chats.runningCount:2 running'
    )
  })
})

describe('withBotChatFold', () => {
  it('sets, replaces and clears one chat, keeping the newest 500', () => {
    expect(withBotChatFold({ a: 'open' }, 'a', 'folded')).toEqual({ a: 'folded' })
    expect(withBotChatFold({ a: 'open', b: 'open' }, 'a', null)).toEqual({ b: 'open' })
    const many = Object.fromEntries(
      Array.from({ length: 500 }, (_, index) => [`k${index}`, 'open' as const])
    )
    const next = withBotChatFold(many, 'new', 'folded')
    expect(Object.keys(next)).toHaveLength(500)
    expect(next.k0).toBeUndefined()
    expect(next.new).toBe('folded')
  })

  it('drops unknown persisted values', () => {
    expect(normalizeBotChatFolds({ a: 'open', b: 'sideways', c: 'folded' })).toEqual({
      a: 'open',
      c: 'folded'
    })
    expect(normalizeBotChatFolds(['open'])).toEqual({})
  })
})

// Guards one count for a chat's open row, its folded line and the sidebar's folded chat, stops included.
import { describe, expect, it } from 'vitest'
import {
  chatFoldCounts,
  chatFoldSummary,
  chatLiveCounts,
  chatTreeStops,
  chatTreeStopWorkspaces,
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
  it('counts a stopped worker as stopped, not running; asking still waits, unreachable is out', () => {
    const stopped = new Set(['w-run', 'w-ask', 'w-gone'])
    const c = chat('c', {
      running: [
        worker('ask', 'needs-you', 'w-ask'),
        worker('run', 'running', 'w-run'),
        worker('gone', 'unreachable', 'w-gone'),
        worker('other', 'running', 'w-other')
      ],
      runningTotal: 4
    })
    const stops = chatTreeStops({ chats: [c], workspaceChats: {} }, stopped)
    expect(chatLiveCounts(c, stops)).toEqual({ waiting: 1, stopped: 2, running: 1 })
    expect(chatFoldCounts(c, stops)).toEqual(chatLiveCounts(c, stops))
    expect(chatFoldCounts(c)).toEqual({ waiting: 1, stopped: 0, running: 2 })
  })

  it('counts the same however many finished workers a surface has paged in', () => {
    const workspaceChats = { 'w-new': 'c', 'w-old': 'c', 'w-else': 'other' }
    const stops = chatTreeStops({ chats: [], workspaceChats }, new Set(['w-old', 'w-else']))
    const firstPage = chat('c', { finished: [worker('new', 'done', 'w-new')], finishedTotal: 2 })
    const paged = chat('c', {
      finished: [worker('new', 'done', 'w-new'), worker('old', 'done', 'w-old')],
      finishedTotal: 2
    })
    expect(chatLiveCounts(firstPage, stops)).toEqual({ waiting: 0, stopped: 1, running: 0 })
    expect(chatLiveCounts(paged, stops)).toEqual(chatLiveCounts(firstPage, stops))
  })

  it('counts a stop once, under the chat whose running worker holds the workspace', () => {
    // The map still names the old chat of a worker that finished there; an agent handed over now
    // runs in that workspace under Home.
    const home = chat('home', {
      origin: 'home',
      running: [worker('handed', 'running', 'w-shared')],
      runningTotal: 1
    })
    const old = chat('old', { finishedTotal: 1 })
    const stops = chatTreeStops(
      { chats: [home, old], workspaceChats: { 'w-shared': 'old' } },
      new Set(['w-shared'])
    )
    expect([home, old].map((each) => chatLiveCounts(each, stops))).toEqual([
      { waiting: 0, stopped: 1, running: 0 },
      { waiting: 0, stopped: 0, running: 0 }
    ])
  })

  it('gives a workspace two chats list running workers in to the first in list order', () => {
    const first = chat('first', { running: [worker('a', 'running', 'w-same')], runningTotal: 1 })
    const second = chat('second', { running: [worker('b', 'running', 'w-same')], runningTotal: 1 })
    const stops = chatTreeStops(
      { chats: [first, second], workspaceChats: { 'w-same': 'second' } },
      new Set(['w-same'])
    )
    expect([...stops.byChat]).toEqual([['first', ['w-same']]])
    expect([first, second].map((each) => chatLiveCounts(each, stops))).toEqual([
      { waiting: 0, stopped: 1, running: 0 },
      { waiting: 0, stopped: 0, running: 1 }
    ])
  })

  it('never counts running below zero', () => {
    const running = [worker('a', 'running', 'w-a'), worker('b', 'running', 'w-b')]
    // A stale total smaller than its listed page.
    const c = chat('c', { running, runningTotal: 1 })
    const counts = chatLiveCounts(
      c,
      chatTreeStops({ chats: [c], workspaceChats: {} }, new Set(['w-a', 'w-b']))
    )
    expect(counts).toEqual({ waiting: 0, stopped: 2, running: 0 })
    expect(chatFoldCounts(chat('idle'))).toBeNull()
  })

  it('says its counts in one order, dropping a zero', () => {
    const t = (_key: string, _fallback: string, values?: Record<string, unknown>): string =>
      String(values?.count)
    expect(chatFoldSummary(t, { waiting: 1, stopped: 2, running: 3 })).toBe('1 · 2 · 3')
    expect(chatFoldSummary(t, { waiting: 0, stopped: 2, running: 3 })).toBe('2 · 3')
  })
})

describe('chatTreeStopWorkspaces', () => {
  it("reads only these chats' workspaces, listed or not, and their running workers'", () => {
    const listed = chat('listed', { running: [worker('x', 'running', 'w-run')] })
    const workspaceChats = { 'w-done': 'listed', 'w-closed': 'closed' }
    expect(chatTreeStopWorkspaces([listed], workspaceChats).toSorted()).toEqual(['w-done', 'w-run'])
  })
})

describe('buildBotSidebarTree stops', () => {
  it('says the stop on the row that holds it, though its workspace lists under another chat', () => {
    // An agent handed over to Home runs in a workspace the map still puts under an older chat.
    const home = chat('home', {
      origin: 'home',
      lastActiveAt: 5,
      running: [worker('handed', 'running', 'w-shared')],
      runningTotal: 1
    })
    const old = chat('old', { tab: true, lastActiveAt: 3, finishedTotal: 1 })
    const tree = buildBotSidebarTree({
      chats: [home, old],
      workspaces: [{ id: 'w-shared' }],
      workspaceChats: { 'w-shared': 'old' },
      foldOf: () => undefined,
      stepsOf: () => 0,
      activeLineId: null,
      stoppedWorkspaces: new Set(['w-shared'])
    })
    expect(tree.chats.map((view) => [view.chat.chatId, view.trailing])).toEqual([
      ['home', { kind: 'summary', counts: { waiting: 0, stopped: 1, running: 0 } }],
      ['old', { kind: 'time', at: 3 }]
    ])
  })

  it('keeps a row with no workspace of its own on its time while it holds no stop', () => {
    const waiting = chat('waiting', {
      tab: true,
      lastActiveAt: 7,
      running: [worker('ask', 'needs-you', 'w-ask'), worker('run', 'running', 'w-run')],
      runningTotal: 2
    })
    const replying = chat('replying', {
      tab: true,
      live: 'replying',
      lastActiveAt: 9,
      running: [worker('busy', 'running', 'w-busy')],
      runningTotal: 1
    })
    const tree = buildBotSidebarTree({
      chats: [waiting, replying],
      workspaces: [],
      workspaceChats: {},
      foldOf: () => undefined,
      stepsOf: () => 0,
      activeLineId: null,
      stoppedWorkspaces: new Set(['w-elsewhere'])
    })
    expect(tree.chats.map((view) => [view.chat.chatId, view.trailing])).toEqual([
      ['waiting', { kind: 'time', at: 7 }],
      ['replying', null]
    ])
  })

  it("counts a folded chat's stopped workers as its open row does; an open one shows its time", () => {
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
    const only = chat('only', { tab: true })
    const workspaceChats = { w3: 'only' }
    const stoppedWorkspaces = new Set(['w2', 'w3'])
    const build = (chats: BotChatTreeChat[], folds: Record<string, 'open'> = {}) =>
      buildBotSidebarTree({
        chats,
        workspaces: ['w0', 'w1', 'w2', 'w3'].map((id) => ({ id })),
        workspaceChats,
        foldOf: (chatId) => folds[chatId],
        stepsOf: () => 0,
        activeLineId: null,
        stoppedWorkspaces
      })
    const stops = chatTreeStops({ chats: [home, only], workspaceChats }, stoppedWorkspaces)
    expect(build([home, only]).chats.map((view) => view.trailing)).toEqual([
      { kind: 'summary', counts: chatLiveCounts(home, stops) },
      { kind: 'summary', counts: chatLiveCounts(only, stops) }
    ])
    expect(chatLiveCounts(only, stops)).toEqual({ waiting: 0, stopped: 1, running: 0 })
    expect(build([home], { home: 'open' }).chats[0]?.trailing).toEqual({ kind: 'time', at: 5 })
  })
})

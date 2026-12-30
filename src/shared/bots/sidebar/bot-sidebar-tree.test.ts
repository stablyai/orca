import { describe, expect, it } from 'vitest'
import type { BotChatFold, BotChatTreeChat, BotChatTreeWorker } from '../chat-tree/bot-chat-tree'
import { botChatListView } from '../chat-tree/bot-chat-tree-view'
import {
  botChatOffersHide,
  botChatShouldResurface,
  normalizeBotHiddenChats,
  splitHiddenBotSidebarChats,
  withBotHiddenChat,
  withoutBotHiddenChats
} from '../chats/bot-hidden-chats'
import { botSidebarListedChats, type BotSidebarWorkspaceLike } from './bot-sidebar-chat-groups'
import { splitOlderBotSidebarChats } from './bot-sidebar-older-chats'
import { buildBotSidebarTree } from './bot-sidebar-tree'
import { chatPaneKey } from '../../agent-session/view/chat-pane-address'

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

const made = (id: string): BotSidebarWorkspaceLike => ({ id, botOwner: { how: 'created' } })

describe('buildBotSidebarTree with the viewer’s live lines', () => {
  const home = (chatId = 'home'): BotChatTreeChat => ({ ...chat(chatId, true, []), origin: 'home' })
  const source = (tab = false) => chat('source', tab, [])

  const linesOf = (tree: ReturnType<typeof buildBotSidebarTree<BotSidebarWorkspaceLike>>) =>
    tree.chats.map((c) => [c.chat.chatId, c.lines.map((l) => l.id)])
  // What the sidebar draws: an open chat's lines, then the stray ones.
  const drawn = (tree: ReturnType<typeof buildBotSidebarTree<BotSidebarWorkspaceLike>>) => [
    ...tree.chats.flatMap((c) => (c.open ? c.lines.map((l) => l.id) : [])),
    ...tree.stray.map((l) => l.id)
  ]

  function viewLiveSideChat(
    folds: Partial<Record<string, BotChatFold>>,
    worker: Partial<BotChatTreeWorker> = {}
  ) {
    const side = source()
    side.running = [{ ...running('worker'), dispatchId: 'dispatch', ...worker }]
    side.runningTotal = 1
    const chats = [home(), side]
    return buildBotSidebarTree({
      chats,
      listedChats: botSidebarListedChats(chats, [
        { paneKey: chatPaneKey('source'), title: 'Source' }
      ]),
      workspaces: [made('worker')],
      workspaceChats: { worker: 'source' },
      lineLive: new Map([['worker', 1]]),
      foldOf: (chatId) => folds[chatId],
      stepsOf: () => 0,
      activeLineId: 'worker'
    })
  }

  it.each<Partial<BotChatTreeWorker>>([
    { state: 'running' },
    { state: 'needs-you' },
    { state: 'asking-bot' },
    { state: 'running', waitsOnBackground: true }
  ])(
    'keeps an unfinished dispatch under the viewer’s idle side chat without a tab: %o',
    (worker) => {
      const tree = viewLiveSideChat({ home: 'open', source: 'open' }, worker)
      expect(linesOf(tree)).toEqual([
        ['home', []],
        ['source', ['worker']]
      ])
      expect(drawn(tree)).toEqual(['worker'])
      expect(tree.stray).toEqual([])
      expect(tree.notes.size).toBe(0)
    }
  )

  it.each<Partial<BotChatTreeWorker>>([{ idle: true }, { state: 'unreachable' }])(
    'leaves a side chat without a tab unlisted when its worker is not active: %o',
    (worker) => {
      const tree = viewLiveSideChat({ home: 'open', source: 'open' }, worker)
      expect(tree.chats.map((c) => c.chat.chatId)).toEqual(['home'])
    }
  )

  it('draws the open line once, as a stray row, while its side chat without a tab is folded', () => {
    for (const home of [undefined, 'open'] as const) {
      const tree = viewLiveSideChat({ home })
      expect(drawn(tree)).toEqual(['worker'])
      expect(tree.stray.map((l) => l.id)).toEqual(['worker'])
    }
  })
})

describe('hidden bot chats partitioning and resurface rules', () => {
  const baseChat = (chatId: string, overrides: Partial<BotChatTreeChat> = {}): BotChatTreeChat => ({
    chatId,
    title: chatId,
    origin: 'side',
    live: 'idle',
    lastActiveAt: 1_000,
    unread: false,
    closed: false,
    tab: true,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0,
    ...overrides
  })

  it('partitions hidden chats out of visible sidebar views so they do not trigger older folding, and keeps untabbed hidden chats listed', () => {
    const home = baseChat('home', { origin: 'home', lastActiveAt: 5_000 })
    const oldVisible = baseChat('old-visible', { lastActiveAt: 100 })
    const oldHidden = baseChat('old-hidden', { lastActiveAt: 100, hidden: true })
    const untabbedHidden = baseChat('untabbed-hidden', {
      lastActiveAt: 100,
      tab: false,
      hidden: true
    })
    const listed = botSidebarListedChats([home, oldVisible, oldHidden, untabbedHidden])
    expect(listed.map((entry) => entry.chatId)).toEqual([
      'home',
      'old-visible',
      'old-hidden',
      'untabbed-hidden'
    ])
    const tree = buildBotSidebarTree({
      chats: [home, oldVisible, oldHidden, untabbedHidden],
      listedChats: listed,
      workspaces: [],
      workspaceChats: {},
      foldOf: () => undefined,
      stepsOf: () => 0,
      activeLineId: null
    })
    const { visible, hidden } = splitHiddenBotSidebarChats(tree.chats)
    expect(visible.map((v) => v.chat.chatId)).toEqual(['home', 'old-visible'])
    expect(hidden.map((v) => v.chat.chatId)).toEqual(['old-hidden', 'untabbed-hidden'])

    // Only 1 visible older chat remains (< OLDER_BOT_CHATS_MIN), so nothing folds into "older".
    const foldTimes = new Map([
      ['home', Number.POSITIVE_INFINITY],
      ['old-visible', 1_000]
    ])
    const olderSplit = splitOlderBotSidebarChats(visible, foldTimes, 2_000, null)
    expect(olderSplit.recent.map((v) => v.chat.chatId)).toEqual(['home', 'old-visible'])
    expect(olderSplit.older).toEqual([])
  })

  it('separates hidden chats in BotChatsPanel view while keeping them searchable', () => {
    const home = baseChat('home', { origin: 'home' })
    const hiddenChat = baseChat('parked', { title: 'Weekly triage', hidden: true })
    const browsed = botChatListView([home, hiddenChat], {
      steps: 0,
      query: '',
      search: null
    })
    expect(browsed.found.map((hit) => hit.chat.chatId)).toEqual(['home'])
    expect(browsed.hidden.map((entry) => entry.chatId)).toEqual(['parked'])
    expect(browsed.onlyHome).toBe(false)

    const searched = botChatListView([home, hiddenChat], {
      steps: 0,
      query: 'triage',
      search: {
        hits: [{ chat: hiddenChat, matches: null }],
        more: 0,
        pending: false,
        failed: false
      }
    })
    expect(searched.found.map((hit) => hit.chat.chatId)).toEqual(['parked'])
    expect(searched.hidden).toEqual([])
  })

  it('only offers hide on live non-home non-run chats and resurfaces on every real activity signal', () => {
    expect(botChatOffersHide(baseChat('side'))).toBe(true)
    expect(botChatOffersHide(baseChat('home', { origin: 'home' }))).toBe(false)
    expect(botChatOffersHide(baseChat('mate', { homeOf: 'Alice' }))).toBe(false)
    expect(botChatOffersHide(baseChat('closed', { closed: true }))).toBe(false)
    expect(botChatOffersHide(baseChat('run:1', { run: { automationId: 'a1', runId: 'r1' } }))).toBe(
      false
    )

    const hiddenAt = 2_000
    expect(botChatShouldResurface(baseChat('idle', { lastActiveAt: 2_000 }), hiddenAt)).toBe(false)
    expect(botChatShouldResurface(baseChat('reply', { live: 'replying' }), hiddenAt)).toBe(true)
    expect(botChatShouldResurface(baseChat('ask', { live: 'needs-you' }), hiddenAt)).toBe(true)
    expect(botChatShouldResurface(baseChat('workers', { runningTotal: 1 }), hiddenAt)).toBe(true)
    expect(botChatShouldResurface(baseChat('msg', { lastActiveAt: 2_001 }), hiddenAt)).toBe(true)
    expect(
      botChatShouldResurface(baseChat('done', { turnDone: { paneKey: 'p', at: 2_001 } }), hiddenAt)
    ).toBe(true)
    expect(
      botChatShouldResurface(
        baseChat('worker-done', {
          finished: [
            {
              key: 'w1',
              title: 'w1',
              state: 'done',
              startedAt: 1_500,
              settledAt: 2_001
            }
          ],
          finishedTotal: 1
        }),
        hiddenAt
      )
    ).toBe(true)
  })

  it('normalizes and updates persisted hidden chat timestamps idempotently', () => {
    const added = withBotHiddenChat(undefined, 'c1', 1000)
    expect(added).toEqual({ c1: 1000 })
    const addedTwo = withBotHiddenChat(added, 'c2', 2000)
    expect(addedTwo).toEqual({ c1: 1000, c2: 2000 })
    expect(withoutBotHiddenChats(addedTwo, ['missing'])).toEqual({
      changed: false,
      next: { c1: 1000, c2: 2000 }
    })
    expect(withoutBotHiddenChats(addedTwo, ['c1'])).toEqual({
      changed: true,
      next: { c2: 2000 }
    })
    expect(withBotHiddenChat(added, 'c1', null)).toBeUndefined()
    expect(normalizeBotHiddenChats({ c1: 1000, bad: -1, nope: 'x' })).toEqual({ c1: 1000 })
  })
})

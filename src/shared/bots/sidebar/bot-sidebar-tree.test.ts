import { describe, expect, it } from 'vitest'
import type { BotChatFold, BotChatTreeChat, BotChatTreeWorker } from '../chat-tree/bot-chat-tree'
import { botSidebarListedChats, type BotSidebarWorkspaceLike } from './bot-sidebar-chat-groups'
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

describe('botSidebarListedChats with keepSideChats and hiddenChatIds', () => {
  const home = (chatId = 'home'): BotChatTreeChat => ({ ...chat(chatId, true, []), origin: 'home' })
  const ownSide = (chatId: string, overrides: Partial<BotChatTreeChat> = {}): BotChatTreeChat => ({
    ...chat(chatId, false, []),
    ...overrides
  })
  const ownPanes = (...sessionIds: string[]) =>
    sessionIds.map((id) => ({ paneKey: chatPaneKey(id), title: id }))

  it('preserves default #80050 behavior when keepSideChats is false or omitted', () => {
    const activeSide = ownSide('active', {
      running: [{ ...running('w1'), dispatchId: 'd1' }],
      runningTotal: 1
    })
    const idleSide = ownSide('idle')
    const chats = [home(), activeSide, idleSide]
    const own = ownPanes('active', 'idle')

    expect(botSidebarListedChats(chats, own).map((c) => c.chatId)).toEqual(['home', 'active'])
    expect(
      botSidebarListedChats(chats, own, { keepSideChats: false }).map((c) => c.chatId)
    ).toEqual(['home', 'active'])
  })

  it('keeps tabless idle side chats listed when keepSideChats is true while enforcing visibility boundaries', () => {
    const kept = ownSide('pr-1', {
      finished: [{ key: 'w-done', title: 'w-done', state: 'done', startedAt: 1, settledAt: 2 }],
      finishedTotal: 1
    })
    const cleared = ownSide('pr-2', { liveSessionId: 'pr-2-live' })
    const closed = ownSide('archived', { closed: true })
    const othersChat = ownSide('teammate-side')
    const othersHome = ownSide('teammate-home', { homeOf: 'Alex' })
    const thread: BotChatTreeChat = { ...ownSide('slack-thread'), origin: 'slack' }
    const chats = [home(), kept, cleared, closed, othersChat, othersHome, thread]
    const own = ownPanes('pr-1', 'pr-2-live', 'teammate-home', 'slack-thread')

    expect(botSidebarListedChats(chats, own, { keepSideChats: true }).map((c) => c.chatId)).toEqual(
      ['home', 'pr-1', 'pr-2']
    )
  })

  it('excludes hidden idle tabless side chats without affecting Home Chat, open tabs, or active workers', () => {
    const hiddenIdle = ownSide('pr-hidden')
    const hiddenCleared = ownSide('pr-cleared', { liveSessionId: 'pr-cleared-live' })
    const hiddenReopened = ownSide('pr-reopened', { tab: true })
    const hiddenActive = ownSide('pr-active', {
      running: [{ ...running('w1'), dispatchId: 'd1' }],
      runningTotal: 1
    })
    const visibleIdle = ownSide('pr-visible')
    const chats = [home(), hiddenIdle, hiddenCleared, hiddenReopened, hiddenActive, visibleIdle]
    const own = ownPanes('pr-hidden', 'pr-cleared-live', 'pr-reopened', 'pr-active', 'pr-visible')
    const hiddenChatIds = new Set([
      'home',
      'pr-hidden',
      'pr-cleared-live',
      'pr-reopened',
      'pr-active'
    ])

    expect(
      botSidebarListedChats(chats, own, { keepSideChats: true, hiddenChatIds }).map((c) => c.chatId)
    ).toEqual(['home', 'pr-reopened', 'pr-active', 'pr-visible'])
  })

  it('immediately hides tabless idle side chats when keepSideChats toggles off and restores non-hidden ones when toggled back on', () => {
    const active = ownSide('active', {
      running: [{ ...running('w1'), dispatchId: 'd1' }],
      runningTotal: 1
    })
    const idleVisible = ownSide('pr-1')
    const idleHidden = ownSide('pr-2')
    const chats = [home(), active, idleVisible, idleHidden]
    const own = ownPanes('active', 'pr-1', 'pr-2')
    const hiddenChatIds = new Set(['pr-2'])

    expect(
      botSidebarListedChats(chats, own, { keepSideChats: true, hiddenChatIds }).map((c) => c.chatId)
    ).toEqual(['home', 'active', 'pr-1'])
    expect(
      botSidebarListedChats(chats, own, { keepSideChats: false, hiddenChatIds }).map(
        (c) => c.chatId
      )
    ).toEqual(['home', 'active'])
    expect(
      botSidebarListedChats(chats, own, { keepSideChats: true, hiddenChatIds }).map((c) => c.chatId)
    ).toEqual(['home', 'active', 'pr-1'])
  })
})

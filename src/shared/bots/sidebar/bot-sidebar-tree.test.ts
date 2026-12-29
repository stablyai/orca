import { describe, expect, it } from 'vitest'
import type { BotChatFold, BotChatTreeChat, BotChatTreeWorker } from '../chat-tree/bot-chat-tree'
import { botSidebarListedChats, type BotSidebarWorkspaceLike } from './bot-sidebar-chat-groups'
import { buildBotSidebarTree } from './bot-sidebar-tree'
import { botWorkspaceTasks } from '../work/bot-worker-title'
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
      branchOf: ({ id }) => [{ id }],
      keptIds: [],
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

describe('buildBotSidebarTree folding finished workers', () => {
  const ids = [
    'finished',
    'crashed',
    'failed',
    'untitled',
    'beside',
    'waiting',
    'parent',
    'unknown'
  ]
  const outcome = (settled: boolean, failed = false) => ({ settled, failed })
  const outcomes = {
    finished: outcome(true),
    crashed: outcome(false),
    failed: outcome(true, true),
    untitled: outcome(true),
    beside: outcome(true),
    waiting: outcome(false),
    parent: outcome(true),
    nested: outcome(true)
  }
  const workspaceTasks = botWorkspaceTasks(
    [
      ...Object.entries(outcomes).map(([id, state]) => ({ id, at: 1, title: id, ...state })),
      { id: 'untitled', at: 2, ...outcome(true, true) },
      // Ran beside the one that succeeded, and failed after that one started.
      { id: 'beside', startedAt: 0, at: 3, title: 'beside', ...outcome(true, true) },
      { id: 'finished', at: 0.5, title: 'first try', ...outcome(true, true) }
    ].map((dispatch) => ({
      chatId: 'home',
      dispatch: { ...dispatch, chatId: 'home', worktreeId: dispatch.id }
    }))
  )

  function linesAt(steps: number, hostTasks: typeof workspaceTasks | undefined = workspaceTasks) {
    const home: BotChatTreeChat = { ...chat('home', true, ['waiting']), origin: 'home' }
    const [view] = buildBotSidebarTree({
      chats: [home],
      workspaces: ids.map(made),
      workspaceChats: {},
      workspaceTasks: hostTasks,
      branchOf: ({ id }) => (id === 'parent' ? [{ id }, { id: 'nested' }] : [{ id }]),
      // Resumed by hand after its report, so only its own status says it waits.
      keptIds: ['nested'],
      foldOf: () => 'open',
      stepsOf: () => steps,
      activeLineId: null
    }).chats
    return { lines: view!.lines.map((line) => line.id).toSorted(), paging: view!.paging }
  }

  it('folds a single finished worker, never a crashed, failed, waiting or unknown one', () => {
    expect(linesAt(0)).toEqual({
      lines: ['beside', 'crashed', 'failed', 'parent', 'unknown', 'untitled', 'waiting'],
      paging: { count: 1, olderHost: false }
    })
    expect(linesAt(1)).toEqual({ lines: ids.toSorted(), paging: null })
  })

  it('keeps the live ones and two more for an older host that does not say who finished', () => {
    const older = Object.fromEntries(ids.map((id) => [id, { title: id }]))
    expect(linesAt(0, older)).toEqual({
      lines: ['crashed', 'finished', 'parent', 'waiting'],
      paging: { count: 4, olderHost: true }
    })
  })

  const dispatched = (id: string, at: number, state: { failed?: boolean; stopped?: true }) => ({
    chatId: 'home',
    dispatch: {
      id,
      at,
      chatId: 'home',
      worktreeId: 'finished',
      title: id,
      settled: true,
      failed: false,
      ...state
    }
  })

  it('keeps a failed worker listed when its retry was stopped or started at that same time', () => {
    const failure = dispatched('try', 5, { failed: true })
    for (const retry of [dispatched('retry', 9, { stopped: true }), dispatched('retry', 5, {})]) {
      expect(linesAt(0, botWorkspaceTasks([failure, retry])).lines).toContain('finished')
    }
  })

  it('folds a worker that was stopped with no failure beside it', () => {
    const tasks = botWorkspaceTasks([dispatched('only', 5, { stopped: true })])
    expect(linesAt(0, tasks).lines).not.toContain('finished')
  })

  it('folds nothing while a current host knows no worker', () => {
    expect(linesAt(0, {})).toEqual({ lines: ids.toSorted(), paging: null })
  })
})

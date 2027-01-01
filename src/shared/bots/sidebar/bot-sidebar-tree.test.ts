import { describe, expect, it } from 'vitest'
import { botChatIsOthers, botOthersWorkScope } from '../sharing/bot-others-work'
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

describe('sidebar live work', () => {
  const liveWork = {
    others: botOthersWorkScope(undefined),
    isOwn: (entry: BotChatTreeChat) => entry.chatId !== 'other',
    childrenOf: () => []
  }
  const input = {
    workspaces: [],
    workspaceChats: {},
    activeLineId: null,
    foldOf: () => 'open' as const,
    stepsOf: () => 0
  }
  const run = { automationId: 'daily', runId: '1' }
  const reply = { ...chat('reply', false, []), live: 'replying' as const }
  const lineLess = (key: string): BotChatTreeWorker => ({
    key,
    title: key,
    state: 'running',
    startedAt: 1
  })
  const listed = (running: BotChatTreeWorker[]): BotChatTreeChat => ({
    ...chat('listed', true, []),
    running,
    runningTotal: running.length
  })

  it('adds only the viewer’s live tabless sessions and runs on opt-in', () => {
    const chats: BotChatTreeChat[] = [
      listed([lineLess('worker')]),
      reply,
      { ...reply, chatId: 'ask', live: 'needs-you' },
      { ...reply, chatId: 'run:1', origin: 'automation', run },
      { ...reply, chatId: 'other' },
      { ...reply, chatId: 'closed', closed: true },
      chat('idle', false, ['a', 'b'])
    ]
    expect(
      buildBotSidebarTree({ ...input, chats, liveWork }).chats.map((v) => v.chat.chatId)
    ).toEqual(['listed', 'reply', 'ask', 'run:1'])
    expect(buildBotSidebarTree({ ...input, chats }).chats).toEqual([
      {
        chat: chats[0],
        workers: [],
        foldable: false,
        open: false,
        trailing: { kind: 'time', at: 1 },
        lines: [],
        paging: null,
        steps: 0
      }
    ])
  })

  it('keeps the active workspace visible once under a folded live tabless Slack chat', () => {
    const tree = buildBotSidebarTree({
      ...input,
      liveWork,
      chats: [{ ...reply, origin: 'slack' }],
      workspaces: [{ id: 'a' }],
      workspaceChats: { a: 'reply' },
      activeLineId: 'a',
      foldOf: () => 'folded'
    })
    expect(tree.chats[0]).toMatchObject({ open: false, lines: [{ id: 'a' }] })
    expect(tree.stray).toEqual([{ id: 'a' }])
  })

  it('shows a standalone worker only after confirming ownership', () => {
    const worker = { ...lineLess('work'), dispatchId: 'dispatch' }
    const chats = [listed([worker])]
    const workers = (others: typeof liveWork.others | null) =>
      buildBotSidebarTree({ ...input, chats, liveWork: { ...liveWork, others } }).chats[0].workers
    const teammate = botOthersWorkScope({
      dispatchIds: ['dispatch'],
      paneKeys: [],
      workspaces: [],
      chatIds: [],
      automationIds: []
    })
    expect(workers(null)).toEqual([])
    expect(workers(liveWork.others)).toEqual([worker])
    expect(workers(teammate)).toEqual([])
    const [folded] = buildBotSidebarTree({
      ...input,
      chats: [listed([worker, running('mine')])],
      liveWork: { ...liveWork, others: teammate },
      workspaces: [{ id: 'mine' }],
      workspaceChats: { mine: 'listed' },
      foldOf: () => 'folded'
    }).chats
    expect(folded.workers).toEqual([])
    expect(folded.trailing).toEqual({ kind: 'summary', counts: { waiting: 0, running: 1 } })
  })

  it('keeps an active remote workspace when only its local twin is listed', () => {
    const remote = { id: 'same', hostId: 'runtime:remote' }
    const tree = buildBotSidebarTree({
      ...input,
      liveWork,
      chats: [listed([])],
      workspaces: [{ id: 'same', hostId: 'local' }, remote],
      workspaceChatsByHost: { 'local\0same': 'listed' },
      activeLine: remote
    })
    expect(tree.chats[0].lines).toEqual([{ id: 'same', hostId: 'local' }])
    expect(tree.stray).toEqual([remote])
  })

  it('moves live lines back to Home between turns', () => {
    const home: BotChatTreeChat = { ...chat('home', true, []), origin: 'home' }
    const lines = (source: BotChatTreeChat) =>
      buildBotSidebarTree({
        ...input,
        liveWork,
        chats: [home, source],
        workspaces: [{ id: 'a' }],
        workspaceChats: { a: 'reply' },
        lineLive: new Map([['a', 1]])
      }).chats.map((v) => v.lines)
    expect(lines(reply)).toEqual([[], [{ id: 'a' }]])
    expect(lines({ ...reply, live: 'idle' })).toEqual([[{ id: 'a' }]])
  })

  it('expands exactly the workers in the folded counts when no line is shown', () => {
    const working = lineLess('active')
    const waiting = { ...running('hidden'), state: 'needs-you' as const }
    const chats = [
      listed([
        working,
        waiting,
        { ...running('idle'), idle: true },
        { ...running('background'), waitsOnBackground: true },
        { ...running('asking'), state: 'asking-bot' },
        { ...running('missing'), state: 'unreachable' }
      ])
    ]
    expect(buildBotSidebarTree({ ...input, chats, liveWork }).chats[0]).toMatchObject({
      foldable: true,
      open: true,
      workers: [working, waiting]
    })
    expect(
      buildBotSidebarTree({ ...input, chats, liveWork, foldOf: () => 'folded' }).chats[0].trailing
    ).toEqual({ kind: 'summary', counts: { waiting: 1, running: 1 } })
  })

  it('covers other chats’ nested lines, unread placements and the active stray on the matching host', () => {
    const hostId = 'runtime:bot'
    const remote = { ...running('nested'), key: 'remote', hostId: 'runtime:remote' }
    const chats = [
      listed([
        running('nested'),
        remote,
        { ...lineLess('unread'), placedWorktreeId: 'root' },
        running('stray')
      ]),
      chat('parent', true, []),
      chat('hidden', false, [])
    ]
    const tree = buildBotSidebarTree({
      ...input,
      chats,
      botHostId: hostId,
      workspaces: [
        { id: 'root', hostId },
        { id: 'stray', hostId }
      ],
      workspaceChats: { root: 'parent', stray: 'hidden' },
      activeLineId: 'stray',
      liveWork: {
        ...liveWork,
        childrenOf: (line) => (line.id === 'root' ? [{ id: 'nested', hostId }] : [])
      }
    })
    expect(tree.stray.map((line) => line.id)).toEqual(['stray'])
    expect(tree.chats[0].workers).toEqual([remote])
  })

  it('keeps every active worker on Home including unsettled work from a closed chat', () => {
    const workers = Array.from({ length: 7 }, (_, i) => lineLess(String(i)))
    workers[0].note = 'from-closed-chat'
    const home: BotChatTreeChat = { ...listed(workers), origin: 'home' }
    const [view] = buildBotSidebarTree({
      ...input,
      chats: [home],
      liveWork,
      foldOf: () => undefined
    }).chats
    expect(view).toMatchObject({
      foldable: true,
      workers,
      trailing: { kind: 'summary', counts: { waiting: 0, running: 7 } }
    })
  })

  it('recognizes other Homes even before the host names other chats, successors and automations', () => {
    const fallback = botOthersWorkScope(undefined)
    expect(botChatIsOthers(reply, fallback)).toBe(false)
    expect(botChatIsOthers({ ...reply, run }, fallback)).toBe(false)
    expect(botChatIsOthers({ ...reply, homeOf: 'Other' }, fallback)).toBe(true)
    const scope = botOthersWorkScope({
      chatIds: ['next'],
      automationIds: ['daily'],
      dispatchIds: [],
      paneKeys: [],
      workspaces: []
    })
    expect(botChatIsOthers({ ...reply, liveSessionId: 'next' }, scope)).toBe(true)
    expect(botChatIsOthers({ ...reply, run }, scope)).toBe(true)
  })
})

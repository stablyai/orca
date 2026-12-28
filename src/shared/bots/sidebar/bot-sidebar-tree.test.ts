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
      workers: [working, waiting, { key: 'asking' }]
    })
    expect(
      buildBotSidebarTree({ ...input, chats, liveWork, foldOf: () => 'folded' }).chats[0].trailing
    ).toEqual({ kind: 'summary', counts: { waiting: 1, running: 1 } })
  })

  it('keeps a worker listed while it asks its bot', () => {
    const asking: BotChatTreeWorker = { ...running('ws'), state: 'asking-bot' }
    const chats = [listed([asking])]
    expect(buildBotSidebarTree({ ...input, chats, liveWork }).chats[0].workers).toEqual([asking])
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

describe('buildBotSidebarTree with a paired server’s workspace', () => {
  // A paired server names its own rows `local` in `identity`; the viewer's `hostId` names the server.
  const pairedRow = {
    id: 'repo::/home/ubuntu/worktrees/wolffish',
    hostId: 'runtime:env-paired' as const,
    identity: { executionHostId: 'local' }
  }

  it('gives each live worker one row: its line when alone there, else its own', () => {
    const worker = (key: string, worktreeId: string, hostId?: string): BotChatTreeWorker => ({
      key,
      title: key,
      state: 'running',
      startedAt: 5,
      worktreeId,
      ...(hostId ? { hostId } : {})
    })
    const shared = { id: 'shared', hostId: 'runtime:env-paired' as const }
    const running = [
      worker('alone', pairedRow.id),
      worker('first', shared.id),
      worker('second', shared.id),
      worker('elsewhere', pairedRow.id, 'runtime:env-other')
    ]
    const view = buildBotSidebarTree({
      chats: [{ ...chat('home', true, []), origin: 'home', running, runningTotal: running.length }],
      workspaces: [pairedRow, shared],
      workspaceChats: {},
      botHostId: 'runtime:env-paired',
      foldOf: () => 'open',
      stepsOf: () => 0,
      activeLineId: null,
      liveWork: { isOwn: () => true, childrenOf: () => [] }
    })
    expect(view.chats[0].lines).toHaveLength(2)
    expect(view.chats[0].workers.map((w) => w.key)).toEqual(['first', 'second', 'elsewhere'])
    expect([...view.lineStartedAt]).toEqual([[`runtime:env-paired\0${pairedRow.id}`, 5]])
  })

  it('never lets a card that is not on screen stand for a worker', () => {
    const view = (startedByFold: 'open' | undefined, extra: BotChatTreeChat[]) =>
      buildBotSidebarTree({
        chats: [chat('starter', true, ['shared']), chat('other', true, []), ...extra],
        workspaces: [{ id: 'shared' }],
        workspaceChats: { shared: 'other' },
        foldOf: (chatId) => (chatId === 'starter' ? 'open' : startedByFold),
        stepsOf: () => 0,
        activeLineId: null,
        liveWork: { isOwn: () => true, childrenOf: () => [] }
      })
    const rows = (tree: ReturnType<typeof view>) => tree.chats[0].workers.map((w) => w.key)
    expect(rows(view('open', []))).toEqual([])
    expect(rows(view(undefined, []))).toEqual(['shared'])
    // A second live worker there, from a chat with no row, ends the line's one-worker stand-in.
    const unlisted = view('open', [chat('unlisted', false, ['shared'])])
    expect(rows(unlisted)).toEqual(['shared'])
    expect(unlisted.lineStartedAt.size).toBe(0)
  })

  it('keeps an asking worker row beside its shown card', () => {
    const asking: BotChatTreeWorker = { ...running('ws'), state: 'asking-bot' }
    const view = buildBotSidebarTree({
      chats: [{ ...chat('home', true, []), origin: 'home', running: [asking] }],
      workspaces: [{ id: 'ws' }],
      workspaceChats: {},
      foldOf: () => 'open',
      stepsOf: () => 0,
      activeLineId: null,
      liveWork: { isOwn: () => true, childrenOf: () => [] }
    })
    expect(view.chats[0].workers).toEqual([asking])
  })

  it('keeps the worker row until "Show more" reveals its card', () => {
    const view = (steps: number) =>
      buildBotSidebarTree({
        chats: [{ ...chat('home', true, []), origin: 'home', running: [running('child')] }],
        workspaces: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'parent' }],
        workspaceChats: {},
        foldOf: () => 'open',
        stepsOf: () => steps,
        activeLineId: null,
        liveWork: {
          isOwn: () => true,
          childrenOf: (line) => (line.id === 'parent' ? [{ id: 'child' }] : [])
        }
      }).chats[0].workers
    expect(view(0)).toHaveLength(1)
    expect(view(1)).toHaveLength(0)
  })

  it('keeps the worker row when its card is collapsed away', () => {
    const view = (worker: BotChatTreeWorker, collapsed: boolean) =>
      buildBotSidebarTree({
        chats: [{ ...chat('home', true, []), origin: 'home', running: [worker] }],
        workspaces: [{ id: 'parent' }],
        workspaceChats: {},
        foldOf: () => 'open',
        stepsOf: () => 0,
        activeLineId: null,
        liveWork: {
          isOwn: () => true,
          childrenOf: (line) => (line.id === 'parent' ? [{ id: 'child' }] : []),
          collapsed: () => collapsed
        }
      }).chats[0].workers
    expect(view(running('child'), false)).toHaveLength(0)
    expect(view(running('child'), true)).toHaveLength(1)
  })
})

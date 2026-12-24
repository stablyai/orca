import { describe, expect, it } from 'vitest'
import { botChatIsOthers, botOthersWorkScope } from './bot-others-work'
import type { BotChatTreeChat, BotChatTreeWorker } from './bot-chat-tree'
import { buildBotChatTree } from './bot-chat-tree-model'
import { buildBotSidebarTree } from './bot-sidebar-tree'
import { botWorkspaceChats, botWorkspaceHostKey } from './bot-workspace-chats'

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

function tree(activeLineId: string | null) {
  return buildBotSidebarTree({
    chats: CHATS,
    workspaces: WORKSPACES,
    workspaceChats: WORKSPACE_CHATS,
    foldOf: () => 'open',
    stepsOf: () => 0,
    activeLineId
  })
}

describe('buildBotSidebarTree', () => {
  it('lists a running worker only under a listed chat', () => {
    const view = tree(null)
    expect(view.chats.map((c) => [c.chat.chatId, c.lines.map((l) => l.id)])).toEqual([
      ['greeting', ['mine']]
    ])
    expect(view.stray).toEqual([])
  })

  it('still shows the open workspace when no listed chat has it', () => {
    expect(tree('theirs-2').stray.map((l) => l.id)).toEqual(['theirs-2'])
    expect(tree('mine').stray).toEqual([])
  })
})

// A kept-open worker: its Dispatch settled in a side chat with no tab here, while its agent works again.
describe('buildBotSidebarTree with the viewer’s live lines', () => {
  const home = (chatId = 'home'): BotChatTreeChat => ({ ...chat(chatId, true, []), origin: 'home' })
  const source = (tab = false) => chat('source', tab, [])

  function view(opts: {
    lineLive?: ReadonlyMap<string, 0 | 1>
    activeLineId?: string | null
    homeOpen?: boolean
    tab?: boolean
    homeId?: string
    chats?: BotChatTreeChat[]
    workspaces?: { id: string }[]
    workspaceChats?: Record<string, string>
  }) {
    const homeId = opts.homeId ?? 'home'
    return buildBotSidebarTree({
      chats: opts.chats ?? [home(homeId), source(opts.tab)],
      workspaces: opts.workspaces ?? [{ id: 'kept' }],
      workspaceChats: opts.workspaceChats ?? { kept: 'source' },
      foldOf: (chatId) => (chatId === homeId ? (opts.homeOpen ? 'open' : undefined) : 'open'),
      stepsOf: () => 0,
      activeLineId: opts.activeLineId ?? null,
      ...(opts.lineLive ? { lineLive: opts.lineLive } : {})
    })
  }
  const linesOf = (tree: ReturnType<typeof view>) =>
    tree.chats.map((c) => [c.chat.chatId, c.lines.map((l) => l.id)])
  // What the sidebar draws: an open chat's lines, then the stray ones.
  const drawn = (tree: ReturnType<typeof view>) => [
    ...tree.chats.flatMap((c) => (c.open ? c.lines.map((l) => l.id) : [])),
    ...tree.stray.map((l) => l.id)
  ]

  it('lists a live line whose chat has no tab under Home Chat, noted as from a closed chat', () => {
    const tree = view({ lineLive: new Map([['kept', 1]]), homeOpen: true })
    expect(linesOf(tree)).toEqual([['home', ['kept']]])
    expect(tree.notes.get('kept')).toBe('from-closed-chat')
    expect(tree.stray).toEqual([])
  })

  it('draws the open live line once: under Home Chat, or as a stray row while Home is folded', () => {
    const live = new Map([['kept', 1 as const]])
    const open = view({ lineLive: live, activeLineId: 'kept', homeOpen: true })
    expect(drawn(open)).toEqual(['kept'])
    expect(open.stray).toEqual([])
    const folded = view({ lineLive: live, activeLineId: 'kept' })
    expect(drawn(folded)).toEqual(['kept'])
    expect(folded.stray.map((l) => l.id)).toEqual(['kept'])
  })

  it('counts moved live lines in folded Home Chat’s summary', () => {
    expect(view({ lineLive: new Map([['kept', 1]]) }).chats[0]?.trailing).toEqual({
      kind: 'summary',
      counts: { waiting: 0, running: 1 }
    })
    expect(view({ lineLive: new Map([['kept', 0]]) }).chats[0]?.trailing).toEqual({
      kind: 'summary',
      counts: { waiting: 1, running: 0 }
    })
  })

  it('counts a moved line once when a worker Home Chat already counts runs in it', () => {
    const tree = view({
      chats: [
        {
          ...chat('home', true, []),
          origin: 'home',
          running: [{ ...running('kept'), state: 'needs-you' }],
          runningTotal: 1
        },
        source()
      ],
      lineLive: new Map([['kept', 0]])
    })
    expect(tree.chats[0]?.trailing).toEqual({ kind: 'summary', counts: { waiting: 1, running: 0 } })
  })

  it('still counts a moved live line when Home Chat’s worker in it rests', () => {
    const tree = view({
      chats: [
        { ...home(), running: [{ ...running('kept'), idle: true }], runningTotal: 1 },
        source()
      ],
      lineLive: new Map([['kept', 1]])
    })
    expect(tree.chats[0]?.trailing).toEqual({ kind: 'summary', counts: { waiting: 0, running: 1 } })
  })

  it('keeps an idle line whose chat has no tab hidden, unless it is open', () => {
    const idle = view({ homeOpen: true })
    expect(linesOf(idle)).toEqual([['home', []]])
    expect(idle.stray).toEqual([])
    const open = view({ homeOpen: true, activeLineId: 'kept' })
    expect(linesOf(open)).toEqual([['home', []]])
    expect(open.stray.map((l) => l.id)).toEqual(['kept'])
  })

  it('leaves a live line under its own chat while that chat has a tab', () => {
    const tree = view({ lineLive: new Map([['kept', 1]]), tab: true, homeOpen: true })
    expect(linesOf(tree)).toEqual([
      ['home', []],
      ['source', ['kept']]
    ])
    expect(tree.notes.has('kept')).toBe(false)
  })

  it('never moves a teammate’s running worker into the viewer’s Home Chat', () => {
    const tree = view({
      chats: [home(), chat('theirs', false, ['their-line'])],
      workspaces: [{ id: 'their-line' }],
      workspaceChats: { 'their-line': 'theirs' },
      homeOpen: true
    })
    expect(linesOf(tree)).toEqual([['home', []]])
    expect(tree.chats[0]?.trailing).not.toMatchObject({ kind: 'summary' })
  })

  it('shows a moved live line within Home Chat’s first page', () => {
    const idle = Array.from({ length: 12 }, (_, i) => ({ id: `idle-${i}` }))
    const tree = view({
      lineLive: new Map([['kept', 1]]),
      workspaces: [...idle, { id: 'kept' }],
      homeOpen: true
    })
    expect(tree.chats[0]?.lines.map((l) => l.id)).toEqual(['kept', 'idle-0', 'idle-1'])
    expect(tree.chats[0]?.paging).not.toBeNull()
  })

  it('moves under a Home Chat not made yet, and notes only the moved line', () => {
    const tree = view({
      homeId: '',
      lineLive: new Map([
        ['kept', 1],
        ['unplaced', 1],
        ['home-line', 1]
      ]),
      workspaces: [{ id: 'kept' }, { id: 'unplaced' }, { id: 'home-line' }],
      workspaceChats: { kept: 'source', 'home-line': '' },
      homeOpen: true
    })
    expect(linesOf(tree)).toEqual([['', ['kept', 'unplaced', 'home-line']]])
    expect([...tree.notes]).toEqual([['kept', 'from-closed-chat']])
  })

  it('places a CLI-created remote workspace under its originChatSessionId without a Dispatch (#70885)', () => {
    const sideOpen = chat('investigate', true, [])
    const tree = buildBotSidebarTree({
      chats: [home(), sideOpen],
      workspaces: [
        {
          id: 'remote-side',
          botOwner: { how: 'created', originChatSessionId: 'investigate' }
        },
        {
          id: 'remote-home',
          botOwner: { how: 'created', originChatSessionId: 'home' }
        },
        {
          id: 'remote-deleted-origin',
          botOwner: { how: 'created', originChatSessionId: 'deleted-chat' }
        }
      ],
      workspaceChats: {},
      foldOf: () => 'open',
      stepsOf: () => 0,
      activeLineId: null
    })
    expect(linesOf(tree)).toEqual([
      ['home', ['remote-home', 'remote-deleted-origin']],
      ['investigate', ['remote-side']]
    ])
    expect(tree.notes.size).toBe(0)
  })

  it('keeps workspaceOriginChats ahead of non-Dispatch extras while letting placed Dispatches win', () => {
    const map = botWorkspaceChats(
      [
        {
          chatId: 'dispatched-chat',
          dispatch: {
            id: 'd1',
            chatId: 'dispatched-chat',
            settled: false,
            failed: false,
            at: 20,
            worktreeId: 'wt-dispatched'
          }
        }
      ],
      [
        { worker: running('wt-cli-with-extra'), settled: false, at: 50 },
        { worker: running('wt-extra-only'), settled: false, at: 60 },
        {
          worker: { ...running('wt-paired-extra'), hostId: 'runtime:remote-1' },
          settled: false,
          at: 70
        }
      ],
      'home',
      ['wt-cli-with-extra', 'wt-dispatched'],
      {
        'wt-cli-with-extra': 'investigate',
        'wt-dispatched': 'investigate'
      }
    )
    expect(map).toEqual({
      'wt-cli-with-extra': 'investigate',
      'wt-extra-only': 'home',
      'wt-dispatched': 'dispatched-chat'
    })

    const homeChat = { ...home(), whoseHome: 'owner' as const }
    const openSide = chat('investigate', true, [])
    const closedSide = { ...chat('closed-side', false, []), closed: true }
    const built = buildBotChatTree({
      chats: [homeChat, openSide, closedSide],
      placed: [],
      workers: new Map(),
      extras: [
        { worker: running('wt-deleted-origin'), settled: false, at: 10 },
        { worker: running('wt-closed-origin'), settled: false, at: 20 },
        {
          worker: { ...running('wt-paired-running'), hostId: 'runtime:env-1' },
          settled: false,
          at: 30,
          originChatSessionId: 'investigate'
        }
      ],
      workspaceOriginChats: {
        'wt-deleted-origin': 'deleted-chat',
        'wt-closed-origin': 'closed-side'
      }
    })
    expect(built.chats.find((c) => c.chatId === 'home')?.running.map((w) => w.worktreeId)).toEqual([
      'wt-deleted-origin',
      'wt-closed-origin'
    ])
    expect(
      built.chats.find((c) => c.chatId === 'investigate')?.running.map((w) => w.worktreeId)
    ).toEqual(['wt-paired-running'])

    const twinTree = buildBotSidebarTree({
      chats: [home(), chat('chat-local', true, []), chat('chat-remote', true, [])],
      workspaces: [
        {
          id: 'twin',
          botOwner: { how: 'created', originChatSessionId: 'chat-local' }
        },
        {
          id: 'twin',
          hostId: 'runtime:env-1',
          botOwner: { how: 'created', originChatSessionId: 'chat-remote' }
        }
      ],
      workspaceChats: { twin: 'chat-local' },
      foldOf: () => 'open',
      stepsOf: () => 0,
      activeLineId: null
    })
    expect(linesOf(twinTree)).toEqual([
      ['home', []],
      ['chat-local', ['twin']],
      ['chat-remote', ['twin']]
    ])

    // Paginated remote Dispatch still beats durable origin, and two remote hosts sharing an id never collide.
    const paginatedAndMultiRemote = buildBotSidebarTree({
      chats: [home(), chat('chat-origin', true, []), chat('chat-dispatch', true, [])],
      workspaces: [
        {
          id: 'shared-remote',
          hostId: 'runtime:env-a',
          botOwner: { how: 'created', originChatSessionId: 'chat-origin' }
        },
        {
          id: 'shared-remote',
          hostId: 'runtime:env-b'
        }
      ],
      workspaceChats: { 'shared-remote': 'chat-dispatch' },
      workspaceChatsByHost: {
        [botWorkspaceHostKey('runtime:env-a', 'shared-remote')]: 'chat-dispatch'
      },
      foldOf: () => 'open',
      stepsOf: () => 0,
      activeLineId: null
    })
    expect(
      paginatedAndMultiRemote.chats.map((entry) => [
        entry.chat.chatId,
        entry.lines.map((line) => line.hostId)
      ])
    ).toEqual([
      ['home', ['runtime:env-b']],
      ['chat-origin', []],
      ['chat-dispatch', ['runtime:env-a']]
    ])

    // Unpaginated federated Dispatch hostEnvironmentId indexes remotely even when worker record is absent.
    const unpaginated = buildBotChatTree({
      chats: [homeChat, chat('chat-new', true, [])],
      placed: [
        {
          chatId: 'chat-new',
          dispatch: {
            id: 'd-paginated-fed',
            chatId: 'chat-new',
            settled: true,
            failed: false,
            at: 100,
            worktreeId: 'wt-fed',
            hostEnvironmentId: 'env-fed'
          }
        }
      ],
      workers: new Map()
    })
    expect(unpaginated.workspaceChatsByHost).toEqual({
      [botWorkspaceHostKey('runtime:env-fed', 'wt-fed')]: 'chat-new'
    })

    // Older host without workspaceChatsByHost still prefers unpaginated workspaceChats over older visible workers.
    const olderChatWithVisible = {
      ...chat('chat-older', true, []),
      finished: [{ ...running('wt-unambiguous'), state: 'done' as const, dispatchId: 'd-old' }]
    }
    const olderHostTree = buildBotSidebarTree({
      chats: [home(), olderChatWithVisible, chat('chat-newer', true, [])],
      workspaces: [{ id: 'wt-unambiguous' }],
      workspaceChats: { 'wt-unambiguous': 'chat-newer' },
      foldOf: () => 'open',
      stepsOf: () => 0,
      activeLineId: null
    })
    expect(linesOf(olderHostTree)).toEqual([
      ['home', []],
      ['chat-older', []],
      ['chat-newer', ['wt-unambiguous']]
    ])

    // Remote-hosted bot: workspaces on the bot's own host match its `local`-keyed Dispatch placements
    // while viewer-local workspaces sharing the same id stay distinct.
    const remoteBotTree = buildBotSidebarTree({
      chats: [home(), chat('chat-origin', true, []), chat('chat-dispatch', true, [])],
      workspaces: [
        {
          id: 'wt-on-bot-host',
          hostId: 'runtime:bot-host',
          botOwner: { how: 'created', originChatSessionId: 'chat-origin' }
        },
        {
          id: 'wt-on-bot-host',
          botOwner: { how: 'created', originChatSessionId: 'chat-origin' }
        }
      ],
      workspaceChats: { 'wt-on-bot-host': 'chat-dispatch' },
      workspaceChatsByHost: {
        [botWorkspaceHostKey('local', 'wt-on-bot-host')]: 'chat-dispatch'
      },
      botHostId: 'runtime:bot-host',
      foldOf: () => 'open',
      stepsOf: () => 0,
      activeLineId: null
    })
    expect(
      remoteBotTree.chats.map((entry) => [
        entry.chat.chatId,
        entry.lines.map((line) => line.hostId ?? 'local')
      ])
    ).toEqual([
      ['home', []],
      ['chat-origin', ['local']],
      ['chat-dispatch', ['runtime:bot-host']]
    ])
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

  it('lists a worker workspace that a paired server runs under the chat that started it', () => {
    const read = buildBotChatTree({
      chats: [
        { ...chat('home', true, []), origin: 'home', whoseHome: 'owner' },
        chat('chat-start', true, [])
      ],
      placed: [
        {
          chatId: 'chat-start',
          dispatch: {
            id: 'd-on-server',
            chatId: 'chat-start',
            settled: true,
            failed: false,
            at: 100,
            worktreeId: pairedRow.id,
            serverEnvironmentId: 'env-paired'
          }
        }
      ],
      workers: new Map()
    })
    const view = buildBotSidebarTree({
      chats: read.chats.map((entry) => ({ ...entry, tab: true })),
      workspaces: [pairedRow],
      workspaceChats: read.workspaceChats,
      workspaceChatsByHost: read.workspaceChatsByHost,
      foldOf: () => 'open',
      stepsOf: () => 0,
      activeLineId: null
    })
    expect(view.chats.map((entry) => [entry.chat.chatId, entry.lines.map((l) => l.id)])).toEqual([
      ['home', []],
      ['chat-start', [pairedRow.id]]
    ])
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

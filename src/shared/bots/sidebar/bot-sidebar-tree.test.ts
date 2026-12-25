import { describe, expect, it } from 'vitest'
import type { BotChatTreeChat, BotChatTreeWorker } from '../bot-chat-tree'
import { buildBotChatTree, placeBotChatDispatches } from '../chat-tree/bot-chat-tree-model'
import { getBotHiddenWorktreeIdentities, getBotWorkerWorktrees } from '../workspaces/bot-homes'
import type { BotSidebarWorkspaceLike } from './bot-sidebar-chat-groups'
import { buildBotSidebarTree } from './bot-sidebar-tree'
import { botWorkspaceChats, botWorkspaceHostKey } from '../workspaces/bot-workspace-chats'
import { getFolderWorkspaceHostIdentity } from '../../folder-workspaces/folder-workspace-worktree'
import { getWorktreeHostIdentity } from '../../worktree/host-qualified-identity'
import type { WorkspaceBotOwner, Worktree } from '../../worktree/types'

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
const made = (id: string): BotSidebarWorkspaceLike => ({ id, botOwner: { how: 'created' } })
const WORKSPACES = [made('theirs-1'), made('mine'), made('theirs-2')]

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
    workspaces?: BotSidebarWorkspaceLike[]
    workspaceChats?: Record<string, string>
  }) {
    const homeId = opts.homeId ?? 'home'
    return buildBotSidebarTree({
      chats: opts.chats ?? [home(homeId), source(opts.tab)],
      workspaces: opts.workspaces ?? [made('kept')],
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

  it('lists an idle attached line whose chat was closed under Home Chat, noted as from a closed chat (#71795)', () => {
    const closed = {
      chats: [home(), { ...source(), closed: true }],
      workspaces: [{ id: 'kept' }]
    }
    const tree = view({ ...closed, homeOpen: true })
    expect(linesOf(tree)).toEqual([['home', ['kept']]])
    expect(tree.notes.get('kept')).toBe('from-closed-chat')
    const folded = view(closed)
    expect(folded.chats[0]?.trailing).toEqual({ kind: 'time', at: 1 })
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
      workspaces: [made('their-line')],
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

describe('buildBotSidebarTree against the rows Projects hides', () => {
  const botHome = { id: 'fw-home', executionHostId: 'local' as const, connectionId: null }
  const botOwner: WorkspaceBotOwner = { installationId: 'inst', botId: 'bot', how: 'created' }
  const row = (id: string, owner?: WorkspaceBotOwner): Worktree => ({
    id,
    repoId: 'repo',
    hostId: 'local',
    path: `/work/${id}`,
    head: 'abc',
    branch: `refs/heads/${id}`,
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    ...(owner ? { botOwner: owner } : {})
  })

  it('lists every one under a chat, but an idle worker the bot created whose chat is not listed (#71795)', () => {
    const attached = ['tabbed', 'untabbed', 'closed', 'deleted'].map((id) => row(`attached-${id}`))
    const workers = ['tabbed', 'untabbed', 'closed', 'deleted'].map((id) =>
      row(`worker-${id}`, botOwner)
    )
    const handedOver = row('handed-untabbed', { ...botOwner, how: 'handed-over' })
    const stamped = [...workers, handedOver]
    const rows = [...attached, row('attached-unused'), ...stamped]
    const children = new Map([[getFolderWorkspaceHostIdentity(botHome), rows]])
    const owner = { botId: 'bot', hostId: 'local' as const, installationId: 'inst' }
    const hidden = getBotHiddenWorktreeIdentities([botHome], children, {
      rows: stamped,
      owners: [owner]
    })
    expect(hidden).toEqual(new Set(rows.map(getWorktreeHostIdentity)))

    const chats = [
      { ...chat('home', true, []), origin: 'home' as const, whoseHome: 'owner' as const },
      chat('tabbed', true, []),
      chat('untabbed', false, []),
      { ...chat('closed', false, []), closed: true }
    ]
    const read = buildBotChatTree({
      chats,
      placed: placeBotChatDispatches(
        chats,
        [...attached, ...stamped].map(({ id }) => ({
          id: `dispatch-${id}`,
          chatId: id.split('-')[1] ?? null,
          settled: true,
          failed: false,
          at: 1,
          worktreeId: id
        }))
      ),
      workers: new Map(),
      homeWorkspaceIds: rows.map(({ id }) => id)
    })
    const view = buildBotSidebarTree({
      ...read,
      workspaces: getBotWorkerWorktrees(botHome, children, { rows: stamped, owner }).childWorktrees,
      foldOf: () => 'open',
      stepsOf: () => 1,
      activeLineId: null
    })
    expect(view.chats.map((c) => [c.chat.chatId, c.lines.map((l) => l.id)])).toEqual([
      [
        'home',
        [
          'attached-closed',
          'attached-deleted',
          'attached-untabbed',
          'attached-unused',
          'handed-untabbed',
          'worker-deleted'
        ]
      ],
      ['tabbed', ['attached-tabbed', 'worker-tabbed']]
    ])
  })
})

import { describe, expect, it } from 'vitest'
import type { BotChatFold, BotChatTreeChat, BotChatTreeWorker } from '../chat-tree/bot-chat-tree'
import { botWorkspaceHostKey } from '../workspaces/bot-workspace-chats'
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

  it('excludes only host-matched usage-limit-stopped workspaces from folded running counts', () => {
    const localHome = home()
    const closedChat: BotChatTreeChat = { ...chat('closed', false, []), closed: true }
    const side = chat('side', true, [])
    side.running = [
      { ...running('wt-shared'), key: 'w-local' },
      { ...running('wt-shared'), key: 'w-remote', hostId: 'runtime:env-1' }
    ]
    side.runningTotal = 2

    const stopped = new Set([botWorkspaceHostKey('local', 'wt-shared')])
    const tree = buildBotSidebarTree({
      chats: [localHome, closedChat, side],
      workspaces: [
        { id: 'wt-shared', hostId: 'local' },
        { id: 'wt-shared', hostId: 'runtime:env-1' }
      ],
      workspaceChats: { 'wt-shared': 'closed' },
      workspaceChatsByHost: {
        [botWorkspaceHostKey('local', 'wt-shared')]: 'closed',
        [botWorkspaceHostKey('runtime:env-1', 'wt-shared')]: 'side'
      },
      botHostId: 'local',
      lineLive: new Map([['wt-shared', 1]]),
      stoppedWorktrees: stopped,
      foldOf: () => undefined,
      stepsOf: () => 0,
      activeLineId: null
    })

    // Home absorbed the closed chat's local moved line, which is stopped -> time, not running.
    expect(tree.chats.find((c) => c.chat.chatId === 'home')?.trailing).toEqual({
      kind: 'time',
      at: 1
    })
    // Side has one local stopped worker and one remote active twin -> 1 running remains.
    expect(tree.chats.find((c) => c.chat.chatId === 'side')?.trailing).toEqual({
      kind: 'summary',
      counts: { waiting: 0, running: 1 }
    })
  })
})

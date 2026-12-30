import { describe, expect, it } from 'vitest'
import type { BotChatFold, BotChatTreeChat, BotChatTreeWorker } from '../chat-tree/bot-chat-tree'
import { botSidebarListedChats, type BotSidebarWorkspaceLike } from './bot-sidebar-chat-groups'
import { placeLinkedWorkspaces } from '../bot-linked-workspace-placement'
import { botWorkspaceHostKey } from '../workspaces/bot-workspace-chats'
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

it('places an explicitly linked instance and leaves its same-id twin under its Dispatch chat', () => {
  const botHostId = 'runtime:bot-host'
  const workspace = { id: 'notes', hostId: botHostId, instanceId: 'original' }
  const twin = { ...workspace, hostId: 'runtime:paired-host' }
  const replacement = { ...workspace, instanceId: 'replacement' }
  const placement = placeLinkedWorkspaces(
    [{ chatId: 'linked', workspaceId: 'notes', instanceId: 'original' }],
    [workspace],
    (row) => row
  )
  const draw = (local: typeof workspace) =>
    buildBotSidebarTree({
      chats: [chat('dispatch', true, []), chat('linked', false, []), chat('paired', true, [])],
      workspaces: [local, twin],
      workspaceChats: { notes: 'dispatch' },
      workspaceChatsByHost: {
        [botWorkspaceHostKey(botHostId, 'notes')]: 'dispatch',
        [botWorkspaceHostKey('runtime:paired-host', 'notes')]: 'paired'
      },
      botHostId,
      listedChats: botSidebarListedChats(
        [chat('dispatch', true, []), chat('linked', false, []), chat('paired', true, [])],
        undefined,
        placement.linkedChats
      ),
      linkedChats: placement.linkedChats,
      workspaceLinksByHost: placement.workspaceLinksByHost,
      foldOf: (chatId) => (chatId === 'linked' ? undefined : 'open'),
      stepsOf: () => 0,
      activeLine: undefined
    }).chats.flatMap(({ chat, lines, open }) =>
      open ? lines.map((row) => [chat.chatId, row.instanceId]) : []
    )

  expect(draw(workspace)).toEqual([
    ['linked', 'original'],
    ['paired', 'original']
  ])
  expect(draw(replacement)).toEqual([
    ['dispatch', 'replacement'],
    ['paired', 'original']
  ])
})

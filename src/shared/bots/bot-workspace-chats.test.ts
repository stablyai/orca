import { describe, expect, it } from 'vitest'
import type { BotChatTreeChat } from './bot-chat-tree'
import { buildBotSidebarTree } from './bot-sidebar-tree'
import { withWorkspaceCreatorChats } from './bot-workspace-chats'

function chat(chatId: string, origin: BotChatTreeChat['origin']): BotChatTreeChat {
  return {
    chatId,
    title: chatId,
    origin,
    live: 'idle',
    lastActiveAt: 1,
    unread: false,
    closed: false,
    tab: true,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  }
}

const CHATS = [chat('home', 'home'), chat('bug-chat', 'side'), chat('other-chat', 'side')]
const created = { installationId: 'install-home', botId: 'bot-1', how: 'created' as const }
// Two paired servers' workspaces: the bot's host keeps no record of them, so its read names no chat.
const FROM_BUG_CHAT = {
  id: 'repo-a::/srv/bug',
  hostId: 'runtime:env-a',
  botOwner: { ...created, chatId: 'bug-chat' }
}
const FROM_OTHER_HOST = {
  id: 'repo-b::/srv/other',
  hostId: 'runtime:env-b',
  botOwner: { ...created, chatId: 'other-chat' }
}
const FROM_HOME = {
  id: 'repo-a::/srv/home',
  hostId: 'runtime:env-a',
  botOwner: { ...created, chatId: 'home' }
}
const UNSTAMPED = { id: 'repo-a::/srv/older', hostId: 'runtime:env-a', botOwner: created }
const GONE_CHAT = {
  id: 'repo-a::/srv/gone',
  hostId: 'runtime:env-a',
  botOwner: { ...created, chatId: 'gone' }
}
const DISPATCHED = {
  id: 'repo-a::/srv/dispatched',
  hostId: 'runtime:env-a',
  botOwner: { ...created, chatId: 'bug-chat' }
}
const LOCAL = { id: 'repo-l::/local/wt', hostId: 'local' }
const WORKSPACES = [
  FROM_BUG_CHAT,
  FROM_OTHER_HOST,
  FROM_HOME,
  UNSTAMPED,
  GONE_CHAT,
  DISPATCHED,
  LOCAL
]
// The host's read: a Dispatch placed one server workspace and one local one.
const HOST_READ = { [DISPATCHED.id]: 'other-chat', [LOCAL.id]: 'bug-chat' }

function linesByChat(hostRead: Readonly<Record<string, string>>) {
  const view = buildBotSidebarTree({
    chats: CHATS,
    workspaces: WORKSPACES,
    workspaceChats: withWorkspaceCreatorChats(CHATS, hostRead, WORKSPACES),
    foldOf: () => 'open',
    stepsOf: () => 0,
    activeLineId: null
  })
  return view.chats.map((entry) => [entry.chat.chatId, entry.lines.map((line) => line.id)])
}

describe('withWorkspaceCreatorChats', () => {
  it("lists a paired server's workspace once, under the bot chat that created it, on every read", () => {
    const expected = [
      ['home', [FROM_HOME.id, UNSTAMPED.id, GONE_CHAT.id]],
      ['bug-chat', [FROM_BUG_CHAT.id, LOCAL.id]],
      ['other-chat', [FROM_OTHER_HOST.id, DISPATCHED.id]]
    ]
    expect(linesByChat(HOST_READ)).toEqual(expected)
    // A refresh is a new read of the same facts.
    expect(linesByChat({ ...HOST_READ })).toEqual(expected)
  })
})

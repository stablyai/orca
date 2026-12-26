import { describe, expect, it } from 'vitest'
import {
  botChatOwningSelection,
  type BotChatFollowCatalog,
  type BotChatOwner,
  type BotChatSelection
} from './bot-chat-follows-selection'

const home = 'home-chat'
const side = 'side-chat'

function catalog(overrides: Partial<BotChatFollowCatalog> = {}): BotChatFollowCatalog {
  return {
    hostId: 'local',
    botId: 'bot-1',
    homeChatId: home,
    chats: [
      {
        chatId: home,
        finished: [],
        running: [{ worktreeId: 'wt-home', paneKey: 'pane-home' }]
      },
      {
        chatId: side,
        liveSessionId: 'side-live',
        finished: [],
        running: [{ worktreeId: 'wt-side', paneKey: 'pane-side' }]
      }
    ],
    workspaceChats: { 'wt-side': side, 'wt-home': home },
    ...overrides
  }
}

function selection(overrides: Partial<BotChatSelection> = {}): BotChatSelection {
  return {
    workspaceId: null,
    contentType: null,
    entityId: null,
    tabId: null,
    paneKey: null,
    ...overrides
  }
}

const owner = (chatId: string, botId = 'bot-1'): BotChatOwner => ({
  hostId: 'local',
  botId,
  chatId
})

describe('bot chat owning the middle selection', () => {
  it('names the chat when the middle is that chat, including the session after /clear', () => {
    const tree = catalog()
    expect(
      botChatOwningSelection(
        selection({ contentType: 'agent-session', entityId: side, workspaceId: 'bot-home' }),
        [tree]
      )
    ).toEqual(owner(side))
    expect(
      botChatOwningSelection(
        selection({ contentType: 'agent-session', entityId: 'side-live', workspaceId: 'wt-home' }),
        [tree]
      )
    ).toEqual(owner(side))
  })

  it('keeps a same-id workspace on another host out of this host’s placement', () => {
    const tree = catalog({
      chats: [
        { chatId: side, finished: [], running: [{ worktreeId: 'wt-twin', hostId: 'runtime:box' }] }
      ],
      workspaceChats: { 'wt-twin': side },
      workspaceChatsByHost: { 'runtime:box\u0000wt-twin': side }
    })
    expect(
      botChatOwningSelection(selection({ workspaceId: 'wt-twin', hostId: 'local' }), [tree])
    ).toBeNull()
    expect(
      botChatOwningSelection(selection({ workspaceId: 'wt-twin', hostId: 'runtime:box' }), [tree])
    ).toEqual(owner(side))
    // An older host sends only the bare map, which cannot tell the twins apart.
    const older = { ...tree, workspaceChatsByHost: undefined }
    expect(
      botChatOwningSelection(selection({ workspaceId: 'wt-twin', hostId: 'local' }), [older])
    ).toBeNull()
    expect(
      botChatOwningSelection(selection({ workspaceId: 'wt-twin', hostId: 'runtime:box' }), [older])
    ).toEqual(owner(side))
  })

  it('reads a paired bot’s own `local` stamps as its host, and a named host first', () => {
    const paired = (overrides: Partial<BotChatFollowCatalog>): BotChatFollowCatalog =>
      catalog({ hostId: 'runtime:box', workspaceChats: {}, ...overrides })
    const onBox = selection({ workspaceId: 'wt-own', hostId: 'runtime:box' })
    const boxOwner = (chatId: string): BotChatOwner => ({ ...owner(chatId), hostId: 'runtime:box' })
    expect(
      botChatOwningSelection(onBox, [
        paired({ workspaceChatsByHost: { 'local\u0000wt-own': side } })
      ])
    ).toEqual(boxOwner(side))
    expect(
      botChatOwningSelection(onBox, [
        paired({
          chats: [{ chatId: side, finished: [], running: [{ worktreeId: 'wt-own' }] }],
          workspaceChatsByHost: {}
        })
      ])
    ).toEqual(boxOwner(side))
    expect(
      botChatOwningSelection(onBox, [
        paired({
          workspaceChatsByHost: { 'runtime:box\u0000wt-own': side, 'local\u0000wt-own': home }
        })
      ])
    ).toEqual(boxOwner(side))
    expect(
      botChatOwningSelection(selection({ workspaceId: 'wt-own', hostId: 'local' }), [
        paired({ workspaceChatsByHost: { 'local\u0000wt-own': side } })
      ])
    ).toBeNull()
  })

  it('does not take a workspace filed under Home for display as owned by Home', () => {
    const handPlaced = { workspaceChats: { 'wt-moved-in': home } }
    const onLocal = selection({ workspaceId: 'wt-moved-in', hostId: 'local' })
    expect(
      botChatOwningSelection(onLocal, [catalog({ ...handPlaced, workspaceChatsByHost: {} })])
    ).toBeNull()
    expect(botChatOwningSelection(onLocal, [catalog(handPlaced)])).toBeNull()
    expect(
      botChatOwningSelection(onLocal, [
        catalog({ ...handPlaced, workspaceChatsByHost: { 'local\u0000wt-moved-in': home } })
      ])
    ).toEqual(owner(home))
  })

  it('stays unknown when two chats claim the selection', () => {
    const other = catalog({
      botId: 'bot-2',
      workspaceChats: { 'wt-side': 'bot-2-chat' }
    })
    expect(
      botChatOwningSelection(selection({ workspaceId: 'wt-side', contentType: 'terminal' }), [
        catalog(),
        other
      ])
    ).toBeNull()
  })
})

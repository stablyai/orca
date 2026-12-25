import { describe, expect, it } from 'vitest'
import type { BotChatTreeChat } from '../bot-chat-tree'
import { botGroupSessionIds, type BotGroup } from '../bot-group'
import {
  botActivityRowChat,
  botGroupItemInGroup,
  botGroupItemSource,
  botGroupNeedSource,
  botNeedChat,
  botWorkerChatMap,
  type BotChatLookup,
  type BotScopeNeed,
  type BotScopeRow
} from './bot-group-items-scope'
import { botItemInChats, botItemsByDispatch, filterBotItems } from '../bot-item-groups'
import { makeTestBotItem } from '../items/bot-item.test-fixture'

const LABELS = { home: 'Home Chat', chatFallback: 'Chat', botSettings: 'Bot settings' }

const harbor: BotGroup = {
  id: 'grp-harbor',
  name: 'Harbor',
  hostId: 'local',
  revision: 1,
  createdAt: 1,
  folder: 'harbor',
  folderWorkspaceId: 'ws-harbor',
  replyMode: { kind: 'mentions' },
  members: [
    { botId: 'kestrel', sessionId: 'harbor-k' },
    { botId: 'linden', sessionId: 'harbor-l' }
  ],
  formerSessionIds: ['harbor-former'],
  threads: [
    {
      id: 'thread-deploy',
      createdAt: 2,
      members: [{ botId: 'kestrel', sessionId: 'harbor-thread-k' }]
    }
  ]
}

const cinder: BotGroup = {
  id: 'grp-cinder',
  name: 'Cinder',
  hostId: 'local',
  revision: 1,
  createdAt: 1,
  folder: 'cinder',
  folderWorkspaceId: 'ws-cinder',
  replyMode: { kind: 'mentions' },
  members: [{ botId: 'kestrel', sessionId: 'cinder-k' }]
}

describe('group Items scope rules', () => {
  const harborScope = [...new Set(botGroupSessionIds([harbor, ...(harbor.threads ?? [])]))].sort()

  it('includes direct group, thread, former-session, and Home Chat handoff items while keeping cross-group handoffs in their target group', () => {
    const scope = harborScope
    const groupItem = makeTestBotItem(1, {
      owner: { botId: 'linden', name: 'Linden' },
      chat: { kind: 'chat', id: 'harbor-l', title: 'Harbor' }
    })
    const threadItem = makeTestBotItem(2, {
      owner: { botId: 'kestrel', name: 'Kestrel' },
      chat: { kind: 'chat', id: 'harbor-thread-k', title: 'Deploy thread' }
    })
    const formerItem = makeTestBotItem(3, {
      owner: { botId: 'linden', name: 'Linden' },
      chat: { kind: 'chat', id: 'harbor-former', title: 'Harbor' }
    })
    // Kestrel handed off from Harbor to Linden's Home Chat.
    const handoffItem = makeTestBotItem(4, {
      owner: { botId: 'linden', name: 'Linden' },
      chat: { kind: 'home', id: 'home-l', title: null },
      madeBy: { botId: 'kestrel', name: 'Kestrel', chatId: 'harbor-k' }
    })
    const cinderHandoff = makeTestBotItem(5, {
      owner: { botId: 'linden', name: 'Linden' },
      chat: { kind: 'home', id: 'home-l', title: null },
      madeBy: { botId: 'kestrel', name: 'Kestrel', chatId: 'cinder-k' }
    })
    const homeItem = makeTestBotItem(6, {
      owner: { botId: 'linden', name: 'Linden' },
      chat: { kind: 'home', id: 'home-l', title: null }
    })
    const cinderItem = makeTestBotItem(7, {
      owner: { botId: 'kestrel', name: 'Kestrel' },
      chat: { kind: 'chat', id: 'cinder-k', title: 'Cinder' }
    })
    // SF2: Asked from Harbor but addressed directly to Cinder — belongs to Cinder for items, workers, and asks alike.
    const crossGroupItem = makeTestBotItem(8, {
      owner: { botId: 'linden', name: 'Linden' },
      chat: { kind: 'chat', id: 'cinder-k', title: 'Cinder' },
      madeBy: { botId: 'kestrel', name: 'Kestrel', chatId: 'harbor-k' }
    })

    const kept = filterBotItems(
      [
        groupItem,
        threadItem,
        formerItem,
        handoffItem,
        cinderHandoff,
        homeItem,
        cinderItem,
        crossGroupItem
      ],
      { chatIds: scope, botIds: null, needsYou: false }
    )
    expect(kept.map((i) => i.number)).toEqual([1, 2, 3, 4])
    expect(botItemInChats(handoffItem, scope)).toBe(true)
    expect(botItemInChats(crossGroupItem, scope)).toBe(false)
    expect(botItemInChats(crossGroupItem, ['cinder-k'])).toBe(true)
    expect(botItemInChats(homeItem, scope)).toBe(false)

    const harborIds = new Set(scope)
    expect(botGroupItemInGroup(handoffItem, harborIds)).toBe(true)
    expect(botGroupItemInGroup(cinderHandoff, harborIds)).toBe(false)
    expect(botGroupItemInGroup(crossGroupItem, harborIds)).toBe(false)
    expect(botGroupItemSource(cinderHandoff, [harbor, cinder], LABELS)).toBe('Cinder')
    expect(botGroupItemSource(crossGroupItem, [harbor, cinder], LABELS)).toBe('Cinder')
    expect(botGroupItemSource(homeItem, [harbor, cinder], LABELS)).toBe('Home Chat')
    expect(botGroupItemSource(cinderItem, [harbor, cinder], LABELS)).toBe('Cinder')
  })

  it('resolves chat ids and outside source labels for asks, workers, sub-workers, retries, and agent-wide asks', () => {
    const linkedItem = makeTestBotItem(10, {
      owner: { botId: 'kestrel', name: 'Kestrel' },
      chat: { kind: 'chat', id: 'harbor-k', title: 'Harbor' },
      links: [
        {
          kind: 'dispatch',
          ref: 'disp-linked',
          latest: null,
          title: null,
          state: 'working',
          host: null,
          startedAt: null,
          settledAt: null,
          report: null,
          pr: null
        }
      ]
    })
    const handoffItem = makeTestBotItem(11, {
      owner: { botId: 'linden', name: 'Linden' },
      chat: { kind: 'home', id: 'home-l', title: null },
      madeBy: { botId: 'kestrel', name: 'Kestrel', chatId: 'harbor-k' },
      links: [
        {
          kind: 'dispatch',
          ref: 'disp-handoff',
          latest: null,
          title: null,
          state: 'working',
          host: null,
          startedAt: null,
          settledAt: null,
          report: null,
          pr: null
        }
      ]
    })
    const crossGroupItem = makeTestBotItem(12, {
      owner: { botId: 'linden', name: 'Linden' },
      chat: { kind: 'chat', id: 'cinder-k', title: 'Cinder' },
      madeBy: { botId: 'kestrel', name: 'Kestrel', chatId: 'harbor-k' },
      links: [
        {
          kind: 'dispatch',
          ref: 'disp-cross',
          latest: null,
          title: null,
          state: 'working',
          host: null,
          startedAt: null,
          settledAt: null,
          report: null,
          pr: null
        }
      ]
    })
    const chats: BotChatTreeChat[] = [
      {
        chatId: 'harbor-thread-k',
        title: 'Deploy thread',
        origin: 'side',
        live: 'idle',
        lastActiveAt: 1,
        unread: false,
        closed: false,
        running: [
          {
            key: 'w-itemless',
            dispatchId: 'disp-itemless',
            title: 'Itemless',
            state: 'needs-you',
            startedAt: 1
          },
          {
            key: 'w-sub',
            dispatchId: 'disp-sub',
            title: 'Sub-worker',
            state: 'running',
            startedAt: 2
          },
          {
            key: 'w-retry',
            dispatchId: 'disp-retry-2',
            title: 'Retry',
            state: 'needs-you',
            startedAt: 3
          }
        ],
        runningTotal: 3,
        finished: [],
        finishedTotal: 0,
        failedTotal: 0
      },
      {
        chatId: 'cinder-k',
        title: 'Cinder',
        origin: 'side',
        live: 'idle',
        lastActiveAt: 1,
        unread: false,
        closed: false,
        running: [
          {
            key: 'w-cinder',
            dispatchId: 'disp-cinder',
            title: 'Cinder worker',
            state: 'needs-you',
            startedAt: 1
          }
        ],
        runningTotal: 1,
        finished: [],
        finishedTotal: 0,
        failedTotal: 0
      }
    ]
    const byDispatch = botItemsByDispatch([linkedItem, handoffItem, crossGroupItem])
    const workerMap = botWorkerChatMap(chats)
    const lookup: BotChatLookup = {
      homeChatId: 'home-k',
      itemOf: (id) => byDispatch.get(id) ?? null,
      workerChatOf: (key) => workerMap.get(key)?.chatId ?? null
    }

    const row = (partial: Partial<Extract<BotScopeRow, { kind: 'worker' }>>): BotScopeRow => ({
      kind: 'worker',
      key: 'w',
      dispatchId: null,
      origin: { kind: 'session' },
      ...partial
    })

    // Linked item, handoff item, itemless worker, sub-worker, and retry dispatch
    expect(botActivityRowChat(row({ key: 'w-linked', dispatchId: 'disp-linked' }), lookup)).toBe(
      'harbor-k'
    )
    expect(botActivityRowChat(row({ key: 'w-handoff', dispatchId: 'disp-handoff' }), lookup)).toBe(
      'harbor-k'
    )
    // SF2: cross-group handoff worker agrees with item scoping (Cinder, not Harbor).
    expect(botActivityRowChat(row({ key: 'w-cross', dispatchId: 'disp-cross' }), lookup)).toBe(
      'cinder-k'
    )
    expect(
      botActivityRowChat(row({ key: 'w-itemless', dispatchId: 'disp-itemless' }), lookup)
    ).toBe('harbor-thread-k')
    expect(botActivityRowChat(row({ key: 'w-sub', dispatchId: 'disp-sub' }), lookup)).toBe(
      'harbor-thread-k'
    )
    expect(botActivityRowChat(row({ key: 'w-retry', dispatchId: 'disp-retry-2' }), lookup)).toBe(
      'harbor-thread-k'
    )
    expect(botActivityRowChat(row({ key: 'w-home', origin: { kind: 'chat' } }), lookup)).toBe(
      'home-k'
    )

    // Needs: Home Chat, side-chat, and agent-wide asks
    expect(botNeedChat({ kind: 'chat' }, lookup)).toBe('home-k')
    expect(botNeedChat({ kind: 'side-chat', sessionId: 'cinder-k' }, lookup)).toBe('cinder-k')
    expect(botNeedChat({ kind: 'connector' }, lookup)).toBeNull()
    expect(botNeedChat({ kind: 'access' }, lookup)).toBeNull()
    expect(botNeedChat({ kind: 'paired-ask' }, lookup)).toBeNull()

    const ctx = {
      groupHostId: 'local',
      groupIds: new Set(harborScope),
      hostGroups: [harbor, cinder],
      labels: LABELS
    }
    const bot = { hostId: 'local', chatSessionId: 'home-k' }
    const sourceOf = (need: BotScopeNeed, chatId: string | null) =>
      botGroupNeedSource(
        need,
        bot,
        ctx,
        { chatId, chat: chats.find((c) => c.chatId === chatId) ?? null },
        lookup.itemOf
      )

    expect(
      sourceOf(
        { kind: 'session', row: row({ key: 'w-itemless', dispatchId: 'disp-itemless' }) },
        'harbor-thread-k'
      )
    ).toBeNull()
    expect(
      sourceOf(
        { kind: 'session', row: row({ key: 'w-cinder', dispatchId: 'disp-cinder' }) },
        'cinder-k'
      )
    ).toBe('Cinder')
    expect(
      sourceOf(
        { kind: 'session', row: row({ key: 'w-cross', dispatchId: 'disp-cross' }) },
        'cinder-k'
      )
    ).toBe('Cinder')
    // Handed workspace agent with no dispatchId and unloaded chat tree falls back to session origin label.
    expect(
      sourceOf(
        {
          kind: 'session',
          row: row({ key: 'w-handed', origin: { kind: 'session', label: 'orca-app' } })
        },
        null
      )
    ).toBe('orca-app')
    expect(sourceOf({ kind: 'chat' }, 'home-k')).toBe('Home Chat')
    expect(sourceOf({ kind: 'side-chat', sessionId: 'unknown-side' }, 'unknown-side')).toBe('Chat')
    expect(sourceOf({ kind: 'connector' }, null)).toBe('Bot settings')
    expect(sourceOf({ kind: 'access' }, null)).toBe('Bot settings')
    expect(sourceOf({ kind: 'paired-ask' }, null)).toBe('Bot settings')
    // Remote paired-computer member ask is not treated as local group even on matching session id.
    expect(
      botGroupNeedSource(
        { kind: 'chat' },
        { hostId: 'runtime:env-1', chatSessionId: 'harbor-k' },
        ctx,
        { chatId: 'harbor-k', chat: null },
        lookup.itemOf
      )
    ).toBe('Home Chat')
  })
})

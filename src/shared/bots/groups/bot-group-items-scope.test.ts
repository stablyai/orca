import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../execution-host/execution-host'
import { filterBotItems } from '../bot-item-groups'
import type { BotItem } from '../items/bot-items'
import { botOthersWorkScope } from '../sharing/bot-others-work'
import {
  botGroupMemberChatIds,
  botScopedOwnWork,
  type BotGroupItemsScope,
  type BotScopeNeed
} from './bot-group-items-scope'

const PAIRED_HOST = toRuntimeExecutionHostId('env_linux_1')
const GROUP_CHAT_IDS = ['bot-group-member-local-1', 'bot-group-member-local-thread-1'] as const

function makeItem(
  uid: string,
  ownerBotId: string,
  chatId: string,
  kind: BotItem['chat']['kind'],
  status: BotItem['status'],
  madeBy: BotItem['madeBy'] = null
): BotItem {
  return {
    uid,
    number: 1,
    owner: { botId: ownerBotId, name: ownerBotId },
    title: uid,
    description: null,
    doneMeans: null,
    status,
    chat: { id: chatId, kind, title: kind === 'home' ? 'Home Chat' : 'Group' },
    madeBy,
    question: null,
    closeNote: null,
    wait: null,
    links: [],
    version: 1,
    lastEventId: 'e1',
    othersLastEventId: 'e1',
    snoozedUntil: null,
    lastActivityAt: 1_000,
    createdAt: 1_000,
    updatedAt: 1_000,
    closedAt: status === 'done' || status === 'canceled' ? 1_000 : null
  }
}

describe('botGroupMemberChatIds (mixed-host group scope)', () => {
  // Guards against cross-host scope leaks (#82720): paired-computer members have no group session
  // on their host, so returning null in group scope would read and count all unrelated Home Chat items.
  const localItems: readonly BotItem[] = [
    makeItem('local-group-open', 'local-bot', GROUP_CHAT_IDS[0], 'chat', 'working'),
    makeItem('local-group-handoff', 'local-bot', 'local-home', 'home', 'working', {
      botId: 'local-bot',
      name: 'local-bot',
      chatId: GROUP_CHAT_IDS[1]
    }),
    makeItem('local-group-closed', 'local-bot', GROUP_CHAT_IDS[0], 'chat', 'done'),
    makeItem('local-home-open', 'local-bot', 'local-home', 'home', 'working'),
    makeItem('local-home-closed', 'local-bot', 'local-home', 'home', 'done')
  ]
  const pairedItems: readonly BotItem[] = [
    makeItem('paired-home-open', 'paired-bot', 'paired-home', 'home', 'working'),
    makeItem('paired-home-closed', 'paired-bot', 'paired-home', 'home', 'done')
  ]

  function collectScope(scope: BotGroupItemsScope) {
    const localChatIds = botGroupMemberChatIds(
      scope,
      LOCAL_EXECUTION_HOST_ID,
      LOCAL_EXECUTION_HOST_ID,
      GROUP_CHAT_IDS
    )
    const pairedChatIds = botGroupMemberChatIds(
      scope,
      LOCAL_EXECUTION_HOST_ID,
      PAIRED_HOST,
      GROUP_CHAT_IDS
    )
    const visible = [
      ...filterBotItems(localItems, { chatIds: localChatIds, botIds: null, needsYou: false }),
      ...filterBotItems(pairedItems, { chatIds: pairedChatIds, botIds: null, needsYou: false })
    ]
    const pairedMatches = (chatId: string | null) =>
      pairedChatIds === null || (chatId !== null && pairedChatIds.includes(chatId))
    const pairedOwnWork = botScopedOwnWork({
      ownNeeds: [{ kind: 'chat' } satisfies BotScopeNeed],
      activity: {
        workers: [
          {
            kind: 'worker',
            key: 'worker:paired-home',
            dispatchId: 'disp-paired-home',
            title: 'Paired Home Chat task',
            dot: 'working',
            origin: { kind: 'chat' },
            paneKey: null,
            workspaceId: null,
            at: 1_000,
            worker: null
          }
        ],
        inProgress: []
      },
      others: botOthersWorkScope(undefined),
      hostId: PAIRED_HOST,
      lookup: { homeChatId: 'paired-home', itemOf: () => null },
      matches: pairedMatches
    })
    return {
      localChatIds,
      pairedChatIds,
      openUids: visible.filter((item) => item.status === 'working').map((item) => item.uid),
      closedCount: visible.filter((item) => item.status === 'done').length,
      pairedAsks: pairedOwnWork.asks,
      pairedWorking: pairedOwnWork.working
    }
  }

  it('excludes unrelated paired-host Home Chat items, closed counts, and asks in group scope', () => {
    const result = collectScope('group')

    expect(result.localChatIds).toEqual(GROUP_CHAT_IDS)
    expect(result.pairedChatIds).toEqual([])
    expect(result.openUids).toEqual(['local-group-open', 'local-group-handoff'])
    expect(result.closedCount).toBe(1)
    expect(result.pairedAsks).toBe(0)
    expect(result.pairedWorking).toBe(0)
  })

  it('includes both local and paired Home Chat items and counts in Everywhere scope', () => {
    const result = collectScope('all')

    expect(result.localChatIds).toBeNull()
    expect(result.pairedChatIds).toBeNull()
    expect(result.openUids).toEqual([
      'local-group-open',
      'local-group-handoff',
      'local-home-open',
      'paired-home-open'
    ])
    expect(result.closedCount).toBe(3)
    expect(result.pairedAsks).toBe(1)
    expect(result.pairedWorking).toBe(1)
  })
})

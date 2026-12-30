import { describe, expect, it } from 'vitest'
import { BotSchema } from '../../bot-types'
import { makeTestBot } from '../core/bot.test-fixture'
import { applyBotUpdates, BotUpdate } from '../../rpc-contract/bots-params'
import type { BotChatTreeChat, BotChatTreeWorker } from '../chat-tree/bot-chat-tree'
import {
  BOT_SIDEBAR_HIDDEN_CHATS_MAX,
  botChatHideFromSidebarState,
  botSidebarHiddenChatKey,
  hiddenChatIdsForBot,
  normalizeBotSidebarHiddenChats,
  staleOrReopenedHiddenChatKeys,
  withBotSidebarChatHidden,
  withoutBotSidebarHiddenChats
} from './bot-sidebar-hidden-chats'

function makeChat(overrides: Partial<BotChatTreeChat> = {}): BotChatTreeChat {
  return {
    chatId: 'chat-1',
    title: 'PR #1',
    origin: 'side',
    live: 'idle',
    lastActiveAt: 100,
    unread: false,
    closed: false,
    tab: false,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0,
    ...overrides
  }
}

const activeWorker: BotChatTreeWorker = {
  key: 'w1',
  title: 'Worker',
  state: 'running',
  startedAt: 1,
  dispatchId: 'd1'
}

describe('bot-sidebar-hidden-chats', () => {
  it('hides, un-hides, scopes by host and bot, and caps entries at BOT_SIDEBAR_HIDDEN_CHATS_MAX', () => {
    const key1 = botSidebarHiddenChatKey('local', 'bot-1', 'chat-1')
    const key2 = botSidebarHiddenChatKey('local', 'bot-1', 'chat-2')
    const otherBotKey = botSidebarHiddenChatKey('local', 'bot-2', 'chat-1')
    const remoteKey = botSidebarHiddenChatKey('runtime:env-1', 'bot-1', 'chat-1')

    let hidden: readonly string[] = []
    hidden = withBotSidebarChatHidden(hidden, key1, true)
    hidden = withBotSidebarChatHidden(hidden, key2, true)
    hidden = withBotSidebarChatHidden(hidden, otherBotKey, true)
    hidden = withBotSidebarChatHidden(hidden, remoteKey, true)

    expect([...hiddenChatIdsForBot(hidden, 'local', 'bot-1')]).toEqual(['chat-1', 'chat-2'])
    expect([...hiddenChatIdsForBot(hidden, 'local', 'bot-2')]).toEqual(['chat-1'])
    expect([...hiddenChatIdsForBot(hidden, 'runtime:env-1', 'bot-1')]).toEqual(['chat-1'])

    // Rapid un-hide / re-hide / no-op un-hide stays clean and preserves reference on no-op.
    const afterUnhide = withBotSidebarChatHidden(hidden, key1, false)
    expect([...hiddenChatIdsForBot(afterUnhide, 'local', 'bot-1')]).toEqual(['chat-2'])
    expect(withBotSidebarChatHidden(afterUnhide, key1, false)).toBe(afterUnhide)

    const rehidden = withBotSidebarChatHidden(afterUnhide, key1, true)
    expect(rehidden.at(-1)).toBe(key1)

    // Overflow drops the oldest keys first.
    const overflow = Array.from({ length: BOT_SIDEBAR_HIDDEN_CHATS_MAX + 5 }, (_, index) =>
      botSidebarHiddenChatKey('local', 'bot-1', `chat-${index}`)
    )
    const normalized = normalizeBotSidebarHiddenChats([...overflow, overflow.at(-1), 42, null, ''])
    expect(normalized).toHaveLength(BOT_SIDEBAR_HIDDEN_CHATS_MAX)
    expect(normalized[0]).toBe(botSidebarHiddenChatKey('local', 'bot-1', 'chat-5'))
    expect(normalized.at(-1)).toBe(
      botSidebarHiddenChatKey('local', 'bot-1', `chat-${BOT_SIDEBAR_HIDDEN_CHATS_MAX + 4}`)
    )
  })

  it('clears hidden keys when a chat is reopened, closed, or missing while keeping other bots untouched', () => {
    const kKeptHidden = botSidebarHiddenChatKey('local', 'bot-1', 'still-hidden')
    const kReopened = botSidebarHiddenChatKey('local', 'bot-1', 'reopened')
    const kReopenedCleared = botSidebarHiddenChatKey('local', 'bot-1', 'cleared-live')
    const kClosed = botSidebarHiddenChatKey('local', 'bot-1', 'closed-chat')
    const kDeleted = botSidebarHiddenChatKey('local', 'bot-1', 'deleted-chat')
    const kOtherBot = botSidebarHiddenChatKey('local', 'bot-2', 'deleted-chat')
    const hidden = [kKeptHidden, kReopened, kReopenedCleared, kClosed, kDeleted, kOtherBot]

    const chats: BotChatTreeChat[] = [
      makeChat({ chatId: 'still-hidden', tab: false, closed: false }),
      makeChat({ chatId: 'reopened', tab: true, closed: false }),
      makeChat({ chatId: 'cleared-root', liveSessionId: 'cleared-live', tab: true, closed: false }),
      makeChat({ chatId: 'closed-chat', tab: false, closed: true })
    ]

    const toClear = staleOrReopenedHiddenChatKeys(hidden, 'local', 'bot-1', chats)
    expect(toClear).toEqual([kReopened, kReopenedCleared, kClosed, kDeleted])

    const pruned = withoutBotSidebarHiddenChats(hidden, new Set(toClear))
    expect(pruned).toEqual([kKeptHidden, kOtherBot])
    expect(withoutBotSidebarHiddenChats(pruned, new Set())).toBe(pruned)
  })

  it('offers Hide from sidebar only on eligible kept tabless side chats and never on Home Chat', () => {
    const keptBot = { keepSideChatsInSidebar: true }
    const defaultBot = { keepSideChatsInSidebar: false }
    const unsetBot = {}

    expect(botChatHideFromSidebarState(defaultBot, makeChat())).toBeNull()
    expect(botChatHideFromSidebarState(unsetBot, makeChat())).toBeNull()
    expect(botChatHideFromSidebarState(keptBot, makeChat({ origin: 'home' }))).toBeNull()
    expect(botChatHideFromSidebarState(keptBot, makeChat({ homeOf: 'Alex' }))).toBeNull()
    expect(botChatHideFromSidebarState(keptBot, makeChat({ origin: 'slack' }))).toBeNull()
    expect(botChatHideFromSidebarState(keptBot, makeChat({ origin: 'automation' }))).toBeNull()
    expect(botChatHideFromSidebarState(keptBot, makeChat({ closed: true }))).toBeNull()
    expect(
      botChatHideFromSidebarState(keptBot, makeChat({ run: { automationId: 'a1', runId: 'r1' } }))
    ).toBeNull()
    expect(botChatHideFromSidebarState(keptBot, makeChat({ tab: true }))).toBeNull()
    expect(botChatHideFromSidebarState(keptBot, makeChat({ tab: undefined }))).toBeNull()

    expect(
      botChatHideFromSidebarState(keptBot, makeChat({ running: [activeWorker], runningTotal: 1 }))
    ).toBe('blocked-active-worker')

    expect(botChatHideFromSidebarState(keptBot, makeChat())).toBe('available')
    expect(
      botChatHideFromSidebarState(
        keptBot,
        makeChat({ running: [{ ...activeWorker, idle: true }], runningTotal: 1 })
      )
    ).toBe('available')
  })

  it('persists keepSideChatsInSidebar through BotSchema, BotUpdate, and applyBotUpdates without clobbering sibling updates', () => {
    const legacy = BotSchema.parse(makeTestBot())
    expect(legacy.keepSideChatsInSidebar).toBeUndefined()

    const malformed = BotSchema.parse({ ...makeTestBot(), keepSideChatsInSidebar: 'yes' })
    expect(malformed.keepSideChatsInSidebar).toBeUndefined()

    const enableParams = BotUpdate.parse({
      botId: legacy.id,
      updates: { keepSideChatsInSidebar: true }
    })
    const enabled = BotSchema.parse(applyBotUpdates(legacy, enableParams.updates))
    expect(enabled.keepSideChatsInSidebar).toBe(true)

    // Unrelated updates must preserve keepSideChatsInSidebar.
    const renamedParams = BotUpdate.parse({
      botId: enabled.id,
      updates: { name: 'PR Reviewer', paused: true }
    })
    const renamed = BotSchema.parse(applyBotUpdates(enabled, renamedParams.updates))
    expect(renamed.name).toBe('PR Reviewer')
    expect(renamed.paused).toBe(true)
    expect(renamed.keepSideChatsInSidebar).toBe(true)

    const disableParams = BotUpdate.parse({
      botId: renamed.id,
      updates: { keepSideChatsInSidebar: false }
    })
    const disabled = BotSchema.parse(applyBotUpdates(renamed, disableParams.updates))
    expect(disabled.keepSideChatsInSidebar).toBe(false)
    expect(disabled.name).toBe('PR Reviewer')
  })
})

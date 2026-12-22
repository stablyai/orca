import { expect, it } from 'vitest'
import { BotSchema, type Bot } from '../bot-types'
import { applyBotUpdates } from '../rpc-contract/bots-params'
import {
  BOT_CHAT_CONTEXT_MAX_CHATS,
  BotChatContextSchema,
  botChatContextScope,
  withBotChatContext
} from './bot-chat-context'

it("resolves a chat's own choice over the bot's default over all, and drops what is left at the default", () => {
  expect(botChatContextScope(undefined, 'a')).toBe('all')
  let context = withBotChatContext(undefined, { default: 'none' })
  expect(botChatContextScope(context, 'a')).toBe('none')
  context = withBotChatContext(context, { chatId: 'a', scope: 'all' })
  expect(botChatContextScope(context, 'a')).toBe('all')
  expect(botChatContextScope(context, 'b')).toBe('none')
  context = withBotChatContext(context, { chatId: 'a', scope: null })
  context = withBotChatContext(context, { default: null })
  expect(context).toBeUndefined()
})

it('keeps the newest per-chat choices within the bound, as the saved record reads them back', () => {
  let context = withBotChatContext(undefined, { chatId: 'first', scope: 'own' })
  for (let i = 0; i < BOT_CHAT_CONTEXT_MAX_CHATS; i += 1) {
    context = withBotChatContext(context, { chatId: `chat-${i}`, scope: 'none' })
  }
  const saved = BotChatContextSchema.parse(JSON.parse(JSON.stringify(context)))
  expect(saved.chats).toHaveLength(BOT_CHAT_CONTEXT_MAX_CHATS)
  expect(botChatContextScope(saved, 'first')).toBe('all')
  expect(botChatContextScope(saved, `chat-${BOT_CHAT_CONTEXT_MAX_CHATS - 1}`)).toBe('none')
})

it('survives a save and reload of the bot, and a malformed one never loses the bot', () => {
  const bot = BotSchema.parse({
    id: 'bot-main',
    name: 'Main',
    hostId: 'local',
    folder: 'main',
    folderWorkspaceId: 'ws-main',
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1
  })
  const chatContext = withBotChatContext(withBotChatContext(undefined, { default: 'own' }), {
    chatId: 'coordination',
    scope: 'all'
  })
  const saved: Bot = applyBotUpdates(bot, { chatContext })
  const reloaded = BotSchema.parse(JSON.parse(JSON.stringify(saved)))
  expect(botChatContextScope(reloaded.chatContext, 'coordination')).toBe('all')
  expect(botChatContextScope(reloaded.chatContext, 'topic')).toBe('own')

  const broken = BotSchema.parse({ ...JSON.parse(JSON.stringify(saved)), chatContext: 'own' })
  expect(broken.id).toBe('bot-main')
  expect(botChatContextScope(broken.chatContext, 'topic')).toBe('all')
})

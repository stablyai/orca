import { expect, it } from 'vitest'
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

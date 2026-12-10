import { describe, expect, it } from 'vitest'
import {
  activeChatModelFallback,
  chatSendModel,
  modelUsageWindow,
  sharedModelFallback
} from './chat-model-fallback'

const fallback = { from: 'fable', to: 'opus', turnItemId: 'turn-1', at: 10 }

describe('chat model fallback', () => {
  it('keeps the picked model as preferred while sends run on the fallback', () => {
    const record = { options: { model: 'fable' }, modelFallback: fallback }
    expect(record.options.model).toBe('fable')
    expect(chatSendModel(record, undefined)).toBe('opus')
    expect(chatSendModel(record, 'fable')).toBe('opus')
  })

  it("leaves a send's own model alone", () => {
    const record = { options: { model: 'fable' }, modelFallback: fallback }
    expect(chatSendModel(record, 'sonnet')).toBeUndefined()
  })

  it('ends when the chat picks another model', () => {
    const record = { options: { model: 'sonnet' }, modelFallback: fallback }
    expect(activeChatModelFallback(record)).toBeNull()
    expect(chatSendModel(record, undefined)).toBeUndefined()
  })

  it('names the window that meters a model apart from the shared ones', () => {
    expect(modelUsageWindow('claude', 'fable')).toBe('fableWeekly')
    expect(modelUsageWindow('claude', 'claude-fable-5-2')).toBe('fableWeekly')
    expect(modelUsageWindow('claude', 'fable[1m]')).toBe('fableWeekly')
    expect(modelUsageWindow('claude', 'opus')).toBeUndefined()
    expect(modelUsageWindow('codex', 'fable')).toBeUndefined()
    expect(modelUsageWindow('claude', undefined)).toBeUndefined()
  })

  it('moves the chats on a metered model together or not at all', () => {
    const chat = (sessionId: string, model: string) => ({
      record: { sessionId, options: { model } }
    })
    const chats = [chat('a', 'fable'), chat('b', 'opus'), chat('c', 'fable')]
    const fallbackOf =
      (to: Record<string, string | undefined>) => (record: { sessionId: string }) =>
        to[record.sessionId]
    // The opus chat runs on the next account as it is, so its own setting does not count.
    expect(sharedModelFallback('claude', chats, fallbackOf({ a: 'opus', c: 'opus' }))).toEqual({
      to: 'opus',
      chats: [chats[0], chats[2]]
    })
    expect(sharedModelFallback('claude', chats, fallbackOf({ a: 'opus' }))).toBeUndefined()
    expect(
      sharedModelFallback('claude', chats, fallbackOf({ a: 'opus', c: 'sonnet' }))
    ).toBeUndefined()
    // A fallback on the same metered window is no fallback.
    expect(
      sharedModelFallback('claude', chats, fallbackOf({ a: 'fable-5', c: 'fable-5' }))
    ).toBeUndefined()
    expect(sharedModelFallback('claude', [chats[1]], fallbackOf({ b: 'sonnet' }))).toBeUndefined()
  })

  it('drops a malformed saved fallback on read', () => {
    const options = { model: 'fable' }
    const saved = (modelFallback: unknown) => activeChatModelFallback({ options, modelFallback })
    expect(saved(fallback)).toEqual(fallback)
    expect(saved({ ...fallback, to: 'fable' })).toBeNull()
    expect(saved({ ...fallback, at: Number.NaN })).toBeNull()
    expect(saved({ from: 'fable' })).toBeNull()
  })
})

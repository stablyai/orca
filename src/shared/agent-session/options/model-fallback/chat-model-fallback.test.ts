import { describe, expect, it } from 'vitest'
import {
  activeChatModelFallback,
  chatModelState,
  chatSendModel,
  modelUsageWindow
} from './chat-model-fallback'

const fallback = { from: 'fable', to: 'opus', turnItemId: 'turn-1', at: 10 }

describe('chat model fallback', () => {
  it('keeps the picked model as preferred while sends run on the fallback', () => {
    const record = { options: { model: 'fable' }, modelFallback: fallback }
    expect(chatModelState(record)).toEqual({ preferred: 'fable', effective: 'opus', fallback })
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
    expect(chatModelState(record)).toEqual({
      preferred: 'sonnet',
      effective: 'sonnet',
      fallback: null
    })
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

  it('drops a malformed saved fallback on read', () => {
    const options = { model: 'fable' }
    const saved = (modelFallback: unknown) => activeChatModelFallback({ options, modelFallback })
    expect(saved(fallback)).toEqual(fallback)
    expect(saved({ ...fallback, to: 'fable' })).toBeNull()
    expect(saved({ ...fallback, at: Number.NaN })).toBeNull()
    expect(saved({ from: 'fable' })).toBeNull()
  })
})

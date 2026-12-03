import { describe, expect, it } from 'vitest'
import { BotSchema } from '../bot-types'
import { applyBotUpdates, BotUpdate } from '../rpc-contract/bots-params'
import { assertBotHandleFree, botHandle } from './bot-handle'
import { makeTestBot } from './bot.test-fixture'

describe('bot handles', () => {
  it('reads old records and preserves identity through omitted, set, and clear updates', () => {
    const old = BotSchema.parse(makeTestBot({ name: '灵犀', folder: 'bot-5' }))
    expect(botHandle(old)).toBe('bot-5')
    const custom = applyBotUpdates(old, { handle: 'lingxi-1' })
    expect(botHandle(custom)).toBe('lingxi-1')
    expect(applyBotUpdates(custom, { name: '秘书' }).handle).toBe('lingxi-1')
    expect(applyBotUpdates(custom, { handle: undefined }).handle).toBe('lingxi-1')
    const cleared = applyBotUpdates(custom, { handle: null })
    expect(cleared).not.toHaveProperty('handle')
    expect(botHandle(cleared)).toBe('bot-5')
    expect(cleared).toEqual(old)
    expect(BotUpdate.parse({ botId: old.id, updates: { handle: null } }).updates).toEqual({
      handle: null
    })
  })

  it.each(['a', 'bot-123', 'a'.repeat(64)])(
    'reads and strictly accepts valid handle %s',
    (handle) => {
      expect(BotSchema.parse(makeTestBot({ handle })).handle).toBe(handle)
      expect(BotUpdate.parse({ botId: 'bot-1', updates: { handle } }).updates.handle).toBe(handle)
    }
  )

  it.each([
    '',
    'UPPER',
    'two--parts',
    '-head',
    'tail-',
    'under_score',
    'with space',
    '灵犀',
    'a'.repeat(65),
    42,
    null
  ])('salvages stored handle %j while rejecting the same non-clear mutation', (handle) => {
    const stored = BotSchema.parse({ ...makeTestBot(), handle })
    expect(stored.handle).toBeUndefined()
    expect(botHandle(stored)).toBe('reviewer')
    if (handle !== null) {
      expect(BotUpdate.safeParse({ botId: 'bot-1', updates: { handle } }).success).toBe(false)
    }
  })

  it('rejects invalid direct host updates before a tolerant record read can hide them', () => {
    expect(() => applyBotUpdates(makeTestBot(), { handle: 'INVALID' })).toThrow('lowercase')
  })

  it('reserves other effective handles on the same host, including a conflicting clear', () => {
    const first = makeTestBot({ handle: 'scout' })
    const other = makeTestBot({ id: 'bot-2', folder: 'writer', handle: 'reviewer' })
    expect(() => assertBotHandleFree([first, other], { ...first, handle: 'reviewer' })).toThrow(
      'already uses'
    )
    expect(() =>
      assertBotHandleFree([first, other], applyBotUpdates(first, { handle: null }))
    ).toThrow('already uses')
    expect(() =>
      assertBotHandleFree([first, { ...other, handle: undefined }], { ...first, handle: 'writer' })
    ).toThrow('already uses')
    expect(() =>
      assertBotHandleFree([first, { ...other, hostId: 'remote' }], { ...first, handle: 'reviewer' })
    ).not.toThrow()
    expect(() => assertBotHandleFree([first], first)).not.toThrow()
  })
})

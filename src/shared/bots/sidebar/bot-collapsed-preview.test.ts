import { describe, expect, it } from 'vitest'
import {
  botPreviewFaceSignal,
  botPreviewSignal,
  type BotPreviewFacts
} from './bot-collapsed-preview'

const facts = (overrides: Partial<BotPreviewFacts>): BotPreviewFacts => ({
  status: 'inactive',
  unread: false,
  paused: false,
  ...overrides
})

describe('botPreviewFaceSignal', () => {
  it('keeps the working ring when a working bot also has unread messages', () => {
    const bot = facts({ status: 'working', unread: true })
    expect(botPreviewFaceSignal(bot)).toBe('working')
    // Ranking is unchanged: unread still outranks working for ordering.
    expect(botPreviewSignal(bot)).toBe('unread')
  })

  it('keeps the working ring for a monitoring bot with unread messages', () => {
    expect(botPreviewFaceSignal(facts({ status: 'monitoring', unread: true }))).toBe('working')
  })

  it('lets attention take precedence over working', () => {
    expect(botPreviewFaceSignal(facts({ status: 'working', unread: true, attention: true }))).toBe(
      'attention'
    )
    expect(botPreviewFaceSignal(facts({ status: 'failed', unread: true }))).toBe('attention')
  })

  it('still reports unread and quiet bots as before', () => {
    expect(botPreviewFaceSignal(facts({ unread: true }))).toBe('unread')
    expect(botPreviewFaceSignal(facts({}))).toBeNull()
    expect(botPreviewFaceSignal(facts({ status: 'working' }))).toBe('working')
  })
})

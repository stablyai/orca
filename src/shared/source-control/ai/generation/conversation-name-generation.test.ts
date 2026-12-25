import { describe, expect, it } from 'vitest'
import { sanitizeGeneratedConversationName } from './conversation-name-generation'

describe('sanitizeGeneratedConversationName', () => {
  it.each([
    '⚠ failed to construct executor: plan model not specified',
    // Title-length clipping can cut the banner mid-phrase (#82066).
    '⚠ failed to construct executor: plan model not',
    '⚠ agent executor error: generating and executing: model not found',
    '⚠ INVALID_ARGUMENT (code 400): bad request',
    '⚠ request failed with status 503: unavailable',
    '⚠ request failed with empty body (code 503)',
    '⚠ There was a network issue connecting to the server, please try again.'
  ])('rejects a provider error banner instead of saving it as a title: %s', (banner) => {
    expect(sanitizeGeneratedConversationName(banner)).toBeNull()
  })

  it('keeps an ordinary generated title', () => {
    expect(sanitizeGeneratedConversationName('Fix the login redirect')).toBe(
      'Fix the login redirect'
    )
  })

  it('keeps a title that merely mentions a warning sign', () => {
    expect(sanitizeGeneratedConversationName('Fix the ⚠ warning icon alignment')).toBe(
      'Fix the ⚠ warning icon alignment'
    )
  })
})

import { describe, expect, it } from 'vitest'
import { formatContextTokenCount } from './native-chat-context-usage-summary'

describe('formatContextTokenCount', () => {
  it('picks the unit after rounding, so just under a million reads 1M', () => {
    expect(formatContextTokenCount(999)).toBe('999')
    expect(formatContextTokenCount(18_640)).toBe('18.6k')
    expect(formatContextTokenCount(999_949)).toBe('999.9k')
    expect(formatContextTokenCount(999_950)).toBe('1M')
    expect(formatContextTokenCount(1_000_000)).toBe('1M')
  })
})

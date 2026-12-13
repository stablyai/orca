import { describe, expect, it } from 'vitest'
import {
  contextUsageRingReadout,
  contextUsageWarningPercentage,
  formatContextTokenCount,
  summarizeContextUsage
} from './native-chat-context-usage-summary'

describe('formatContextTokenCount', () => {
  it('picks the unit after rounding, so just under a million reads 1M', () => {
    expect(formatContextTokenCount(999)).toBe('999')
    expect(formatContextTokenCount(18_640)).toBe('18.6k')
    expect(formatContextTokenCount(999_949)).toBe('999.9k')
    expect(formatContextTokenCount(999_950)).toBe('1M')
    expect(formatContextTokenCount(1_000_000)).toBe('1M')
  })
})

describe('contextUsageRingReadout', () => {
  it('projects autoCompactAtTokens into a tick position and marks approaching compaction critical', () => {
    const mid = summarizeContextUsage({
      usedTokens: 372_718,
      windowTokens: 1_048_576,
      percentage: 36,
      autoCompactAtTokens: 500_000,
      estimated: true,
      categories: []
    })
    expect(contextUsageRingReadout(mid)).toEqual({
      filled: 36,
      critical: false,
      tokens: { used: '372.7k', window: '1M' },
      autoCompact: { tokens: '500k', percentage: 48 }
    })

    const nearCompact = summarizeContextUsage({
      usedTokens: 460_000,
      windowTokens: 1_048_576,
      percentage: 44,
      autoCompactAtTokens: 500_000,
      estimated: true,
      categories: []
    })
    expect(contextUsageRingReadout(nearCompact)).toEqual({
      filled: 44,
      critical: true,
      tokens: { used: '460k', window: '1M' },
      autoCompact: { tokens: '500k', percentage: 48 }
    })
    expect(contextUsageWarningPercentage(nearCompact)).toBe(92)

    const amberCompact = summarizeContextUsage({
      usedTokens: 410_000,
      windowTokens: 1_048_576,
      percentage: 39,
      autoCompactAtTokens: 500_000,
      estimated: true,
      categories: []
    })
    expect(contextUsageWarningPercentage(amberCompact)).toBe(82)
    expect(contextUsageRingReadout(amberCompact).critical).toBe(false)

    const withoutThreshold = summarizeContextUsage({
      usedTokens: 460_000,
      windowTokens: 1_048_576,
      percentage: 44,
      estimated: true,
      categories: []
    })
    expect(contextUsageWarningPercentage(withoutThreshold)).toBe(44)
    expect(contextUsageRingReadout(withoutThreshold).critical).toBe(false)
  })
})

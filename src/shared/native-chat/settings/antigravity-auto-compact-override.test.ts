import { describe, expect, it } from 'vitest'
import {
  antigravityAutoCompactOverrideEnv,
  normalizeAntigravityAutoCompactOverride,
  parseAntigravityAutoCompactOverride,
  readAntigravityAutoCompactOverrideEnv,
  resolveAntigravityAutoCompactTokens
} from './antigravity-auto-compact-override'

describe('antigravity auto-compact override', () => {
  it('parses and normalizes token counts, K/M shorthand, and percentages', () => {
    expect(parseAntigravityAutoCompactOverride('500000')).toEqual({
      kind: 'tokens',
      tokens: 500_000
    })
    expect(parseAntigravityAutoCompactOverride(' 500k ')).toEqual({
      kind: 'tokens',
      tokens: 500_000
    })
    expect(parseAntigravityAutoCompactOverride('0.5m')).toEqual({
      kind: 'tokens',
      tokens: 500_000
    })
    expect(parseAntigravityAutoCompactOverride('80%')).toEqual({
      kind: 'percentage',
      percentage: 80
    })
    expect(normalizeAntigravityAutoCompactOverride(' 500k ')).toBe('500K')
    expect(normalizeAntigravityAutoCompactOverride('0.5m')).toBe('0.5M')
    expect(normalizeAntigravityAutoCompactOverride(' 80% ')).toBe('80%')
    expect(normalizeAntigravityAutoCompactOverride('500000')).toBe('500000')
  })

  it('rejects empty, zero, negative, oversized percentage, and malformed values', () => {
    for (const invalid of [
      '',
      '   ',
      '0',
      '-500K',
      '0%',
      '101%',
      '500KB',
      '1e5',
      'abc',
      '1'.repeat(33)
    ]) {
      expect(parseAntigravityAutoCompactOverride(invalid)).toBeNull()
      expect(normalizeAntigravityAutoCompactOverride(invalid)).toBeNull()
    }
    expect(parseAntigravityAutoCompactOverride(null)).toBeNull()
    expect(parseAntigravityAutoCompactOverride(undefined)).toBeNull()
  })

  it('resolves a threshold only when strictly below the model context window', () => {
    expect(resolveAntigravityAutoCompactTokens('500K', 1_048_576)).toBe(500_000)
    expect(resolveAntigravityAutoCompactTokens('0.5M', 1_048_576)).toBe(500_000)
    expect(resolveAntigravityAutoCompactTokens('80%', 1_048_576)).toBe(838_861)
    expect(resolveAntigravityAutoCompactTokens('100%', 1_048_576)).toBeUndefined()
    expect(resolveAntigravityAutoCompactTokens('1048576', 1_048_576)).toBeUndefined()
    expect(resolveAntigravityAutoCompactTokens('1.5M', 1_048_576)).toBeUndefined()
    expect(resolveAntigravityAutoCompactTokens('500K', 0)).toBeUndefined()
  })

  it('reads AGY_CLI_AUTO_COMPACT_OVERRIDE case-insensitively on Windows only', () => {
    expect(
      readAntigravityAutoCompactOverrideEnv({ agy_cli_auto_compact_override: '400K' }, 'linux')
    ).toBeNull()
    expect(
      readAntigravityAutoCompactOverrideEnv({ agy_cli_auto_compact_override: '400K' }, 'win32')
    ).toBe('400K')
    expect(
      readAntigravityAutoCompactOverrideEnv(
        {
          agy_cli_auto_compact_override: '200K',
          AGY_CLI_AUTO_COMPACT_OVERRIDE: '500K'
        },
        'win32'
      )
    ).toBe('500K')
    expect(antigravityAutoCompactOverrideEnv({ antigravityAutoCompactOverride: '500k' })).toEqual({
      AGY_CLI_AUTO_COMPACT_OVERRIDE: '500K'
    })
    expect(
      antigravityAutoCompactOverrideEnv({ antigravityAutoCompactOverride: null })
    ).toBeUndefined()
  })
})

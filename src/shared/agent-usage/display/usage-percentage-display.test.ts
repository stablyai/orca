import { expect, it } from 'vitest'
import {
  decodeStoredUsageOverrides,
  normalizeUsagePercentageDisplayByProvider,
  resolveUsagePercentageDisplay,
  getDisplayedUsagePercentage
} from './usage-percentage-display'

it('preserves pinned providers across a profile round trip while legacy and malformed entries follow the default', () => {
  const stored = JSON.parse('{"first":"remaining","second":"used","unknown":"invalid"}')
  const saved = normalizeUsagePercentageDisplayByProvider(stored)
  expect(saved).toEqual({ first: 'remaining', second: 'used' })
  const restored = normalizeUsagePercentageDisplayByProvider(JSON.parse(JSON.stringify(saved)))
  expect(
    ['first', 'second', 'unknown', 'missing'].map((id) =>
      getDisplayedUsagePercentage(18, resolveUsagePercentageDisplay('remaining', restored, id))
    )
  ).toEqual([82, 18, 82, 82])
  expect(resolveUsagePercentageDisplay('used', restored, 'first')).toBe('remaining')
  expect(resolveUsagePercentageDisplay('remaining', undefined, 'first')).toBe('remaining')
})

it('distinguishes a missing preference from an unreadable map before allowing replacement', () => {
  expect(decodeStoredUsageOverrides(null)).toEqual({})
  expect(decodeStoredUsageOverrides(undefined)).toBeUndefined()
  expect(decodeStoredUsageOverrides('{"first":')).toBeUndefined()
  expect(decodeStoredUsageOverrides('{"first":"used"}')).toEqual({ first: 'used' })
})

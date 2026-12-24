import { describe, expect, it } from 'vitest'
import { orderEffortLevels } from './effort-level-order'

describe('orderEffortLevels', () => {
  it('puts default after ranked levels and leaves other unranked choices in place', () => {
    const fallback = { value: 'default', label: 'Default' }
    const auto = { value: 'auto', label: 'Auto' }
    const menu = [
      { value: 'max' },
      { value: 'high' },
      fallback,
      { value: 'medium' },
      { value: 'low' },
      auto
    ]

    const ordered = orderEffortLevels(menu)

    expect(ordered.map((choice) => choice.value)).toEqual([
      'low',
      'medium',
      'high',
      'max',
      'auto',
      'default'
    ])
    expect(ordered.at(-1)).toBe(fallback)
    expect(ordered.at(-2)).toBe(auto)
  })
})

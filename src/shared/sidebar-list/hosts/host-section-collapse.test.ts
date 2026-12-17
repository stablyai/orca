import { describe, expect, it } from 'vitest'
import { isHostSectionCollapsed } from './host-section-collapse'

describe('isHostSectionCollapsed', () => {
  it('honours a lane collapsed in the project view after switching to a host filter', () => {
    expect(isHostSectionCollapsed(new Set(['all']), 'all', 'ssh:box')).toBe(true)
    expect(isHostSectionCollapsed(new Set(['all:host:ssh:box']), 'all', 'ssh:box')).toBe(true)
    expect(isHostSectionCollapsed(new Set(), 'all', 'ssh:box')).toBe(false)
  })
})

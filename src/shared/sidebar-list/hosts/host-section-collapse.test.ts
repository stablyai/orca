import { describe, expect, it } from 'vitest'
import type { GroupHeaderRow } from '../row-types'
import { isHostSectionCollapsed, scopeHostSectionCollapse } from './host-section-collapse'

describe('isHostSectionCollapsed', () => {
  it('honours a lane collapsed in the project view after switching to a host filter', () => {
    expect(isHostSectionCollapsed(new Set(['all']), 'all', 'ssh:box')).toBe(true)
    expect(isHostSectionCollapsed(new Set(['all:host:ssh:box']), 'all', 'ssh:box')).toBe(true)
    expect(isHostSectionCollapsed(new Set(), 'all', 'ssh:box')).toBe(false)
  })

  it('keeps the lane header key aligned with the inherited collapse key', () => {
    const lane: GroupHeaderRow = {
      type: 'header',
      key: 'all',
      count: 1,
      icon: { kind: 'all' },
      hostId: 'ssh:box'
    }
    expect(
      scopeHostSectionCollapse({
        rows: [lane],
        plannedRows: [lane],
        collapsedGroups: new Set(['all'])
      })[0]
    ).toMatchObject({ collapseKey: 'all' })
    expect(
      scopeHostSectionCollapse({
        rows: [lane],
        plannedRows: [lane],
        collapsedGroups: new Set(['all:host:ssh:box'])
      })[0]
    ).toMatchObject({ collapseKey: 'all:host:ssh:box' })
  })
})

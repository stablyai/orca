import { describe, expect, it } from 'vitest'
import type { GroupHeaderRow } from '../row-types'
import { scopeHostSectionCollapse } from './host-section-collapse'

describe('scopeHostSectionCollapse', () => {
  it('keeps remote lane collapse under its own host-scoped key', () => {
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
    ).toMatchObject({ collapseKey: 'all:host:ssh:box' })
    expect(
      scopeHostSectionCollapse({
        rows: [lane],
        plannedRows: [lane],
        collapsedGroups: new Set(['all:host:ssh:box'])
      })[0]
    ).toMatchObject({ collapseKey: 'all:host:ssh:box' })
  })
})

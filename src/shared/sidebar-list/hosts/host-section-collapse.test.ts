import { describe, expect, it } from 'vitest'
import type { GroupHeaderRow, Row } from '../row-types'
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
    const child: Row = {
      type: 'pending-creation',
      key: 'child',
      creationId: 'c1',
      repo: undefined
    }
    const projectViewCollapsed = scopeHostSectionCollapse({
      rows: [lane, child],
      plannedRows: [lane],
      collapsedGroups: new Set(['all'])
    })
    expect(projectViewCollapsed).toHaveLength(2)
    expect(projectViewCollapsed[0]).toMatchObject({ collapseKey: 'all:host:ssh:box' })

    const hostViewCollapsed = scopeHostSectionCollapse({
      rows: [lane, child],
      plannedRows: [lane],
      collapsedGroups: new Set(['all:host:ssh:box'])
    })
    expect(hostViewCollapsed).toHaveLength(1)
    expect(hostViewCollapsed[0]).toMatchObject({ collapseKey: 'all:host:ssh:box' })
  })
})

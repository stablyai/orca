import { describe, expect, it, vi } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../layout-owner-switch'
import {
  buildHeadlessTabGroupMove,
  buildHeadlessTabGroupSplit,
  collectTabGroupLayoutGroupIds
} from './tab-group-moves'

vi.mock('../layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))

describe('switch-off parity: buildHeadlessTabGroupMove and buildHeadlessTabGroupSplit', () => {
  it('prunes pre-existing empty tab groups and their layout leaves on move and split with switch off', () => {
    expect(ORCA_LAYOUT_OWNER_IS_MAIN).toBe(false)
    const groups = [
      { id: 'g-source', tabOrder: ['tab-1', 'tab-2'] },
      { id: 'g-target', tabOrder: ['tab-3'] },
      { id: 'g-empty', tabOrder: [] }
    ]
    const layout = {
      type: 'split' as const,
      direction: 'horizontal' as const,
      ratio: 0.5,
      first: { type: 'leaf' as const, groupId: 'g-source' },
      second: {
        type: 'split' as const,
        direction: 'horizontal' as const,
        ratio: 0.5,
        first: { type: 'leaf' as const, groupId: 'g-target' },
        second: { type: 'leaf' as const, groupId: 'g-empty' }
      }
    }

    const moved = buildHeadlessTabGroupMove({
      groups,
      layout,
      tabId: 'tab-1',
      targetGroupId: 'g-target'
    })
    expect(moved).not.toBeNull()
    expect(moved!.groups.map((g) => g.id)).toEqual(['g-source', 'g-target'])
    expect([...collectTabGroupLayoutGroupIds(moved!.layout)]).not.toContain('g-empty')

    const split = buildHeadlessTabGroupSplit({
      groups,
      layout,
      tabId: 'tab-1',
      targetGroupId: 'g-target',
      splitDirection: 'right',
      newGroupId: 'g-new'
    })
    expect(split).not.toBeNull()
    expect(split!.groups.map((g) => g.id)).toEqual(['g-source', 'g-target', 'g-new'])
    expect([...collectTabGroupLayoutGroupIds(split!.layout)]).not.toContain('g-empty')
  })
})

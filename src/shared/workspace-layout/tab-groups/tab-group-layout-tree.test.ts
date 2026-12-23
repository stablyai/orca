import { describe, expect, it } from 'vitest'
import type { TabGroupLayoutNode } from './tab-types'
import { collapseWorktreeGroupLayout } from './tab-group-layout-tree'

const leaf = (groupId: string): TabGroupLayoutNode => ({ type: 'leaf', groupId })
const split = (
  direction: 'horizontal' | 'vertical',
  first: TabGroupLayoutNode,
  second: TabGroupLayoutNode
): TabGroupLayoutNode => ({ type: 'split', direction, first, second, ratio: 0.5 })

describe('collapseWorktreeGroupLayout focus after closing the active group', () => {
  it('focuses the group touching the closed edge in a same-axis nested split', () => {
    // [A | N | B] after Split Right on A in [A | B].
    const layout = split('horizontal', split('horizontal', leaf('A'), leaf('N')), leaf('B'))
    expect(collapseWorktreeGroupLayout(layout, 'B', 'B').activeGroupId).toBe('N')
  })

  it('breaks the tie in reading order when the neighbour is split on the other axis', () => {
    // B's left edge touches both rows of ((A | N) / C); the top row wins, then its group beside B.
    const layout = split(
      'horizontal',
      split('vertical', split('horizontal', leaf('A'), leaf('N')), leaf('C')),
      leaf('B')
    )
    expect(collapseWorktreeGroupLayout(layout, 'B', 'B').activeGroupId).toBe('N')
  })
})

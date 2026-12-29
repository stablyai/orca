import { describe, expect, it } from 'vitest'
import { insertLeafBeside, removeLayoutLeaf } from './terminal-pane-tree'

describe('removeLayoutLeaf', () => {
  it('equalizes the row that a close joins', () => {
    // Why: closing B promotes the C|D split into A's row; auto-equalize must see the joined row.
    let tree = insertLeafBeside({ type: 'leaf', leafId: 'A' }, 'A', 'B', 'right', 'equalize')
    tree = insertLeafBeside(tree, 'B', 'C', 'bottom', 'equalize')
    tree = insertLeafBeside(tree, 'C', 'D', 'right', 'equalize')
    const joined = removeLayoutLeaf(tree, 'B', true)
    expect(joined?.type === 'split' ? joined.ratio : undefined).toBe(0.333)
  })
})

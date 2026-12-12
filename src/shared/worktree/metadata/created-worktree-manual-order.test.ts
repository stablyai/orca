import { describe, expect, it } from 'vitest'
import {
  planCreatedWorktreeManualOrder,
  type CreatedWorktreeManualOrderPlan,
  type ManualOrderSiblingRow
} from './created-worktree-manual-order'

function applyPlan(
  rows: readonly ManualOrderSiblingRow[],
  newId: string,
  plan: CreatedWorktreeManualOrderPlan
): ManualOrderSiblingRow[] {
  const updates = new Map(plan.companionUpdates.map((u) => [u.worktreeId, u.manualOrder]))
  const next = rows.map((row) =>
    updates.has(row.id) ? { ...row, manualOrder: updates.get(row.id) } : row
  )
  next.push({ id: newId, isMainWorktree: false, manualOrder: plan.manualOrder })
  return next
}

function orderedIds(rows: readonly ManualOrderSiblingRow[]): string[] {
  return [...rows]
    .filter((row) => !row.isArchived && !row.isPinned)
    .sort((a, b) => (b.manualOrder ?? b.sortOrder ?? 0) - (a.manualOrder ?? a.sortOrder ?? 0))
    .map((row) => row.id)
}

describe('planCreatedWorktreeManualOrder', () => {
  it('inserts directly below main when main is at the top and no active anchor is provided', () => {
    const siblings: ManualOrderSiblingRow[] = [
      { id: 'r1::/repo', isMainWorktree: true, manualOrder: 3000 },
      { id: 'r1::/repo/wt-a', isMainWorktree: false, manualOrder: 2000 },
      { id: 'r1::/repo/wt-b', isMainWorktree: false, manualOrder: 1000 }
    ]

    const plan = planCreatedWorktreeManualOrder({ siblings, now: 10_000 })
    expect(plan).toEqual({ manualOrder: 2500, companionUpdates: [] })
    expect(orderedIds(applyPlan(siblings, 'r1::/repo/wt-new', plan))).toEqual([
      'r1::/repo',
      'r1::/repo/wt-new',
      'r1::/repo/wt-a',
      'r1::/repo/wt-b'
    ])
  })

  it('inserts directly below the active creating workspace and keeps main on top', () => {
    const siblings: ManualOrderSiblingRow[] = [
      { id: 'r1::/repo', isMainWorktree: true, manualOrder: 3000 },
      { id: 'r1::/repo/wt-a', isMainWorktree: false, manualOrder: 2000 },
      { id: 'r1::/repo/wt-b', isMainWorktree: false, manualOrder: 1000 }
    ]

    const plan = planCreatedWorktreeManualOrder({
      siblings,
      anchorWorktreeId: 'r1::/repo/wt-a',
      now: 10_000
    })
    expect(plan).toEqual({ manualOrder: 1500, companionUpdates: [] })
    expect(orderedIds(applyPlan(siblings, 'r1::/repo/wt-new', plan))).toEqual([
      'r1::/repo',
      'r1::/repo/wt-a',
      'r1::/repo/wt-new',
      'r1::/repo/wt-b'
    ])
  })

  it('places the first child below main when main is the only workspace, including legacy sortOrder-only rows', () => {
    const siblings: ManualOrderSiblingRow[] = [
      { id: 'r1::/repo', isMainWorktree: true, sortOrder: 5000 }
    ]

    const plan = planCreatedWorktreeManualOrder({ siblings, now: 10_000 })
    expect(plan).toEqual({ manualOrder: 4000, companionUpdates: [] })
    expect(orderedIds(applyPlan(siblings, 'r1::/repo/wt-1', plan))).toEqual([
      'r1::/repo',
      'r1::/repo/wt-1'
    ])
  })

  it('preserves top-of-list placement when the user dragged another workspace above main and no anchor is active', () => {
    const siblings: ManualOrderSiblingRow[] = [
      { id: 'r1::/repo/wt-pinned-top', isMainWorktree: false, manualOrder: 4000 },
      { id: 'r1::/repo', isMainWorktree: true, manualOrder: 3000 }
    ]

    const plan = planCreatedWorktreeManualOrder({ siblings, now: 10_000 })
    expect(plan).toEqual({ manualOrder: 10_000, companionUpdates: [] })
    expect(orderedIds(applyPlan(siblings, 'r1::/repo/wt-new', plan))).toEqual([
      'r1::/repo/wt-new',
      'r1::/repo/wt-pinned-top',
      'r1::/repo'
    ])
  })

  it('keeps main on top across 30 consecutive creations by bumping only main when the gap collapses', () => {
    let rows: ManualOrderSiblingRow[] = [
      { id: 'r1::/repo', isMainWorktree: true, manualOrder: 1_700_000_000_000 },
      { id: 'r1::/repo/wt-0', isMainWorktree: false, manualOrder: 1_699_999_999_000 }
    ]
    let bumpedCount = 0

    for (let i = 1; i <= 30; i += 1) {
      const plan = planCreatedWorktreeManualOrder({
        siblings: rows,
        now: 1_700_000_000_000 + i * 100
      })
      if (plan.companionUpdates.length > 0) {
        expect(plan.companionUpdates.map((u) => u.worktreeId)).toEqual(['r1::/repo'])
        bumpedCount += 1
      }
      rows = applyPlan(rows, `r1::/repo/wt-${i}`, plan)
    }

    expect(bumpedCount).toBeGreaterThan(0)
    const ids = orderedIds(rows)
    expect(ids[0]).toBe('r1::/repo')
    expect(ids[1]).toBe('r1::/repo/wt-30')
    expect(ids[2]).toBe('r1::/repo/wt-29')
    expect(ids.at(-1)).toBe('r1::/repo/wt-0')
  })

  it('reindexes the repo when the gap below a middle anchor collapses while preserving existing relative order', () => {
    const siblings: ManualOrderSiblingRow[] = [
      { id: 'r1::/repo', isMainWorktree: true, manualOrder: 3000 },
      { id: 'r1::/repo/wt-a', isMainWorktree: false, manualOrder: 2000 },
      { id: 'r1::/repo/wt-b', isMainWorktree: false, manualOrder: 1999.5 }
    ]

    const plan = planCreatedWorktreeManualOrder({
      siblings,
      anchorWorktreeId: 'r1::/repo/wt-a',
      now: 10_000
    })
    expect(plan.companionUpdates).toEqual([
      { worktreeId: 'r1::/repo', manualOrder: 10_000 },
      { worktreeId: 'r1::/repo/wt-a', manualOrder: 9000 },
      { worktreeId: 'r1::/repo/wt-b', manualOrder: 7000 }
    ])
    expect(plan.manualOrder).toBe(8000)
    expect(orderedIds(applyPlan(siblings, 'r1::/repo/wt-new', plan))).toEqual([
      'r1::/repo',
      'r1::/repo/wt-a',
      'r1::/repo/wt-new',
      'r1::/repo/wt-b'
    ])
  })

  it('ignores nested children when determining the top row and walks a nested active anchor up to its top-level root', () => {
    const siblings: ManualOrderSiblingRow[] = [
      { id: 'r1::/repo', isMainWorktree: true, manualOrder: 3000 },
      // Nested child has a newer timestamp rank than main, which must not displace main as index 0.
      {
        id: 'r1::/repo/child-of-main',
        isMainWorktree: false,
        manualOrder: 9000,
        parentWorktreeId: 'r1::/repo'
      },
      { id: 'r1::/repo/wt-a', isMainWorktree: false, manualOrder: 2000 },
      {
        id: 'r1::/repo/child-of-a',
        isMainWorktree: false,
        manualOrder: 9500,
        parentWorktreeId: 'r1::/repo/wt-a'
      },
      { id: 'r1::/repo/wt-b', isMainWorktree: false, manualOrder: 1000 }
    ]

    const fromNoAnchor = planCreatedWorktreeManualOrder({ siblings, now: 20_000 })
    expect(fromNoAnchor).toEqual({ manualOrder: 2500, companionUpdates: [] })

    const fromNestedAnchor = planCreatedWorktreeManualOrder({
      siblings,
      anchorWorktreeId: 'r1::/repo/child-of-a',
      now: 20_000
    })
    expect(fromNestedAnchor).toEqual({ manualOrder: 1500, companionUpdates: [] })
  })

  it('ignores archived and globally pinned rows and matches Windows path-separator variants', () => {
    const siblings: ManualOrderSiblingRow[] = [
      { id: 'r1::C:/repo/pinned', isMainWorktree: false, isPinned: true, manualOrder: 9000 },
      { id: 'r1::C:/repo/archived', isMainWorktree: false, isArchived: true, manualOrder: 8000 },
      { id: 'r1::C:/repo', isMainWorktree: true, manualOrder: 3000 },
      { id: 'r1::C:/repo/wt-a', isMainWorktree: false, manualOrder: 2000 }
    ]

    const plan = planCreatedWorktreeManualOrder({
      siblings,
      anchorWorktreeId: 'r1::c:\\repo\\wt-a',
      now: 10_000
    })
    expect(plan).toEqual({ manualOrder: 1000, companionUpdates: [] })
  })
})

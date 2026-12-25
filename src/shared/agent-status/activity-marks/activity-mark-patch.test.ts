import { describe, expect, it } from 'vitest'
import {
  applyActivityMarkPatch,
  diffActivityMarks,
  type ActivityMarks
} from './activity-mark-patch'

const EMPTY: ActivityMarks = {
  acknowledgedAgentsByPaneKey: {},
  activityClearedAtByPaneKey: {},
  manuallyUnreadTurnsByPaneKey: {}
}
const NOW = 1_000

describe('applyActivityMarkPatch', () => {
  it('merges reads from two devices to the same mark in either order, capped at host time', () => {
    const a = { acknowledgedAgentsByPaneKey: { p: 400 } }
    const b = { acknowledgedAgentsByPaneKey: { p: 9_999 } }
    const ab = applyActivityMarkPatch(applyActivityMarkPatch(EMPTY, a, NOW).marks, b, NOW).marks
    const ba = applyActivityMarkPatch(applyActivityMarkPatch(EMPTY, b, NOW).marks, a, NOW).marks
    expect(ab.acknowledgedAgentsByPaneKey).toEqual({ p: NOW })
    expect(ba.acknowledgedAgentsByPaneKey).toEqual({ p: NOW })
    // A stored read already past the host clock is bounded, so it can't keep hiding turns until then.
    const ahead = { ...EMPTY, acknowledgedAgentsByPaneKey: { p: 2_000 } }
    const read = applyActivityMarkPatch(ahead, { acknowledgedAgentsByPaneKey: { p: 500 } }, NOW)
    expect(read.marks.acknowledgedAgentsByPaneKey).toEqual({ p: NOW })
  })

  it('lets unread delete a read and undo lower a clear, and reports only effective changes', () => {
    const start: ActivityMarks = {
      ...EMPTY,
      acknowledgedAgentsByPaneKey: { p: 500 },
      activityClearedAtByPaneKey: { p: 700 }
    }
    const { marks, applied } = applyActivityMarkPatch(
      start,
      {
        acknowledgedAgentsByPaneKey: { p: null },
        activityClearedAtByPaneKey: { p: 200 },
        manuallyUnreadTurnsByPaneKey: { p: 450, q: null }
      },
      NOW
    )
    expect(marks).toEqual({
      acknowledgedAgentsByPaneKey: {},
      activityClearedAtByPaneKey: { p: 200 },
      manuallyUnreadTurnsByPaneKey: { p: 450 }
    })
    expect(applied).toEqual({
      acknowledgedAgentsByPaneKey: { p: null },
      activityClearedAtByPaneKey: { p: 200 },
      manuallyUnreadTurnsByPaneKey: { p: 450 }
    })
    // Replaying the same change is a no-op.
    expect(applyActivityMarkPatch(marks, applied, NOW).applied).toEqual({})
  })

  it('round-trips a whole-record diff back into the same marks', () => {
    const before: ActivityMarks = { ...EMPTY, acknowledgedAgentsByPaneKey: { p: 1, q: 2 } }
    const after: ActivityMarks = {
      ...EMPTY,
      acknowledgedAgentsByPaneKey: { q: 3, r: 4 },
      activityClearedAtByPaneKey: { p: 5 }
    }
    expect(applyActivityMarkPatch(before, diffActivityMarks(before, after), NOW).marks).toEqual(
      after
    )
  })
})

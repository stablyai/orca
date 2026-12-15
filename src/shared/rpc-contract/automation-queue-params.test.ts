import { describe, expect, it } from 'vitest'
import {
  AutomationQueueAdd,
  AutomationQueueMove,
  AutomationQueueTarget
} from './automation-queue-params'
import { AutomationUpdateFields } from './automations/automation-params'

describe('automation queue params', () => {
  it('trims an added item and keeps its optional fields', () => {
    expect(
      AutomationQueueAdd.parse({
        id: 'auto-1',
        label: '  OP-46 ',
        title: ' Plan paused ',
        source: 'resume',
        index: 0
      })
    ).toEqual({ id: 'auto-1', label: 'OP-46', title: 'Plan paused', source: 'resume', index: 0 })
  })

  it.each([
    ['a blank label', { id: 'auto-1', label: '   ' }],
    ['a missing automation id', { label: 'OP-1' }],
    ['an unknown source', { id: 'auto-1', label: 'OP-1', source: 'later' }],
    ['a label over 120 characters', { id: 'auto-1', label: 'x'.repeat(121) }]
  ])('rejects %s', (_case, params) => {
    expect(AutomationQueueAdd.safeParse(params).success).toBe(false)
  })

  it('requires a whole, non-negative move index', () => {
    expect(AutomationQueueMove.safeParse({ id: 'a', itemId: 'i', index: 2 }).success).toBe(true)
    expect(AutomationQueueMove.safeParse({ id: 'a', itemId: 'i', index: -1 }).success).toBe(false)
    expect(AutomationQueueMove.safeParse({ id: 'a', itemId: 'i', index: 1.5 }).success).toBe(false)
    expect(AutomationQueueTarget.safeParse({ id: '' }).success).toBe(false)
  })

  it('accepts a parallel-run limit from 1 to 8 and null to clear it', () => {
    expect(AutomationUpdateFields.parse({ maxParallelRuns: 3 }).maxParallelRuns).toBe(3)
    expect(AutomationUpdateFields.parse({ maxParallelRuns: null }).maxParallelRuns).toBeNull()
    expect(AutomationUpdateFields.parse({}).maxParallelRuns).toBeUndefined()
    for (const invalid of [0, 9, 2.5, '2']) {
      expect(AutomationUpdateFields.safeParse({ maxParallelRuns: invalid }).success).toBe(false)
    }
  })
})

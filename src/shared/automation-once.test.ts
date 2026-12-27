import { describe, expect, it } from 'vitest'
import { assertAutomationOnce, WAIT_MAX_DEADLINE_MS } from './automation-once'

const DAY_MS = 24 * 60 * 60 * 1000
const CREATED_AT = 1_700_000_000_000

describe('assertAutomationOnce', () => {
  it('accepts a deadline a full year after the automation was made', () => {
    expect(WAIT_MAX_DEADLINE_MS).toBe(365 * DAY_MS)
    expect(() =>
      assertAutomationOnce({ createdAt: CREATED_AT, once: { by: CREATED_AT + 365 * DAY_MS } })
    ).not.toThrow()
    expect(() =>
      assertAutomationOnce({ createdAt: CREATED_AT, once: { by: CREATED_AT + 365 * DAY_MS + 1 } })
    ).toThrow('--by must be within a year.')
  })

  it('keeps rejecting a deadline that is not after the automation was made', () => {
    expect(() =>
      assertAutomationOnce({ createdAt: CREATED_AT, once: { by: CREATED_AT } })
    ).toThrow('A run-once automation needs a --by time after it was made.')
  })
})

import { describe, expect, it } from 'vitest'
import { AutomationCreate, AutomationUpdateFields } from './automation-params'

const base = {
  name: 'Daily',
  prompt: 'Summarize',
  agentId: 'claude',
  rrule: '30 9 * * *',
  dtstart: 0
}

describe('automation skipScheduleSpread params', () => {
  it('accepts the opt-out on create and update, and omission (the default)', () => {
    for (const schema of [AutomationCreate, AutomationUpdateFields]) {
      expect(schema.safeParse({ ...base, skipScheduleSpread: true }).success).toBe(true)
      expect(schema.safeParse({ ...base, skipScheduleSpread: false }).success).toBe(true)
      expect(schema.safeParse(base).success).toBe(true)
      const parsed = schema.safeParse({ ...base, skipScheduleSpread: true })
      expect(parsed.success && parsed.data.skipScheduleSpread).toBe(true)
    }
  })

  it('reads a non-boolean opt-out as absent, like the other optional booleans', () => {
    for (const schema of [AutomationCreate, AutomationUpdateFields]) {
      const parsed = schema.safeParse({ ...base, skipScheduleSpread: 'yes' })
      expect(parsed.success && parsed.data.skipScheduleSpread).toBeUndefined()
    }
  })
})

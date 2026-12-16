import { describe, expect, it } from 'vitest'
import { AutomationCreate, AutomationUpdateFields } from './automation-params'

const create = {
  name: 'Daily',
  prompt: 'Summarize',
  agentId: 'claude',
  rrule: '30 9 * * *',
  dtstart: 0
}

describe('automation account params', () => {
  it('lets an update clear the account and its fallback with an empty string', () => {
    const parsed = AutomationUpdateFields.safeParse({ account: '', accountFallback: '' })
    expect(parsed.success).toBe(true)
    expect(parsed.data).toMatchObject({ account: '', accountFallback: '' })
  })

  it('keeps system as its own selection and still refuses a blank account on create', () => {
    expect(AutomationUpdateFields.safeParse({ account: 'system' }).data).toMatchObject({
      account: 'system'
    })
    expect(AutomationCreate.safeParse({ ...create, account: '' }).success).toBe(false)
  })
})

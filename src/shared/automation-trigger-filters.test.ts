import { describe, expect, it } from 'vitest'
import { withTriggerNames } from './automation-trigger-filters'
import type { AutomationConnectorEventTrigger } from './automation-event-triggers'

const rule = { in: ['P-1'] } as unknown as AutomationConnectorEventTrigger

describe('withTriggerNames caps connector names without splitting emoji', () => {
  it('keeps a saved name well-formed when an emoji straddles the 200-unit cap', () => {
    const name = 'a'.repeat(199) + '😀tail'
    const named = withTriggerNames(rule, { 'P-1': name })
    expect(named.names?.['P-1']).toBeDefined()
    expect(named.names?.['P-1']?.isWellFormed()).toBe(true)
  })

  it('keeps a short name unchanged', () => {
    const named = withTriggerNames(rule, { 'P-1': 'Priority one' })
    expect(named.names?.['P-1']).toBe('Priority one')
  })
})

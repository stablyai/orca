import { describe, expect, it } from 'vitest'
import { formatAgentTypeLabel } from './agent-type-label'

describe('formatAgentTypeLabel', () => {
  it('returns the original string for Object.prototype property names', () => {
    expect(formatAgentTypeLabel('__proto__')).toBe('__proto__')
    expect(formatAgentTypeLabel('constructor')).toBe('constructor')
    expect(formatAgentTypeLabel('claude')).toBe('Claude')
  })

  it('uses the optional fallback label only when agentType is empty or unknown', () => {
    expect(formatAgentTypeLabel(undefined)).toBe('Agent')
    expect(formatAgentTypeLabel(null, '代理程式')).toBe('代理程式')
    expect(formatAgentTypeLabel('unknown', '代理程式')).toBe('代理程式')
    expect(formatAgentTypeLabel('claude', '代理程式')).toBe('Claude')
  })
})

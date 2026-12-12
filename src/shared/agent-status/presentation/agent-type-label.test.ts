import { describe, expect, it } from 'vitest'
import { formatAgentTypeLabel } from './agent-type-label'

describe('formatAgentTypeLabel', () => {
  it('returns the original string for Object.prototype property names', () => {
    expect(formatAgentTypeLabel('__proto__')).toBe('__proto__')
    expect(formatAgentTypeLabel('constructor')).toBe('constructor')
    expect(formatAgentTypeLabel('claude')).toBe('Claude')
  })
})

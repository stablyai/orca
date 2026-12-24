import { describe, expect, it } from 'vitest'
import { MAX_CONTEXT_CHARS, trimAgentSessionContext } from './agent-session-context-budget'

describe('trimAgentSessionContext', () => {
  it('reports the exact number of dropped characters and stays within budget', () => {
    const value = 'x'.repeat(40_000)
    const out = trimAgentSessionContext(value)
    const marker = '\n\n[Earlier terminal output omitted: 4054 characters]\n\n'
    expect(out).toBe(`${marker}${'x'.repeat(MAX_CONTEXT_CHARS - marker.length)}`)
    expect(out.length).toBeLessThanOrEqual(MAX_CONTEXT_CHARS)
  })

  it('reports the exact count when the cut lands inside a surrogate pair', () => {
    const value = `${'😀'.repeat(20_000)}a`
    const out = trimAgentSessionContext(value, 'log')
    const marker = '\n\n[Earlier log omitted: 4044 characters]\n\n'
    expect(out.startsWith(marker)).toBe(true)
    const tail = out.slice(marker.length)
    expect(tail.length).toBe(value.length - 4044)
    expect(tail.startsWith('😀')).toBe(true)
    expect(out.length).toBeLessThanOrEqual(MAX_CONTEXT_CHARS)
  })

  it('falls back to the default label when a custom label would fill the budget', () => {
    const value = 'x'.repeat(40_000)
    const out = trimAgentSessionContext(value, 'y'.repeat(35_961))
    const marker = '\n\n[Earlier terminal output omitted: 4054 characters]\n\n'
    expect(out).toBe(`${marker}${'x'.repeat(MAX_CONTEXT_CHARS - marker.length)}`)
    expect(out.length).toBeLessThanOrEqual(MAX_CONTEXT_CHARS)
  })
})

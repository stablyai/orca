import { describe, expect, it } from 'vitest'
import {
  normalizeUsageDetailsViewByAgent,
  resolveAgentUsageDetailsView
} from './usage-details-view'

describe('usageDetailsViewByAgent persistence helpers', () => {
  it('normalizes persisted per-agent views and drops invalid entries', () => {
    expect(normalizeUsageDetailsViewByAgent(null)).toEqual({})
    expect(normalizeUsageDetailsViewByAgent(['ring'])).toEqual({})
    expect(
      normalizeUsageDetailsViewByAgent({
        codex: 'trend',
        claude: 'pace',
        antigravity: 'ring',
        broken: 'pie',
        '': 'trend'
      })
    ).toEqual({
      codex: 'trend',
      claude: 'pace',
      antigravity: 'ring'
    })
  })

  it('seeds every unset agent from the legacy global view and respects per-agent overrides', () => {
    const legacyGlobal = 'trend'
    const overrides = { codex: 'pace' as const }

    expect(resolveAgentUsageDetailsView('codex', overrides, legacyGlobal)).toBe('pace')
    expect(resolveAgentUsageDetailsView('claude', overrides, legacyGlobal)).toBe('trend')
    expect(resolveAgentUsageDetailsView('antigravity', undefined, legacyGlobal)).toBe('trend')
    expect(resolveAgentUsageDetailsView('copilot', {}, 'ring')).toBe('ring')
  })
})

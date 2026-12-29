import { describe, expect, it } from 'vitest'
import { automationProviders } from './automation-definition'

describe('automationProviders', () => {
  it('keeps legacy single-provider automations', () => {
    expect(automationProviders({ agentId: 'codex' })).toEqual(['codex'])
  })

  it('returns the configured provider list in order', () => {
    expect(automationProviders({ agentId: 'codex', providers: ['codex', 'muse'] })).toEqual([
      'codex',
      'muse'
    ])
  })
})

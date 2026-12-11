import { describe, expect, it } from 'vitest'
import { harnessAgentName, harnessLine } from './cloud-bots-harness'

describe('cloud bot harness', () => {
  it('names Claude Code and Codex, and an unknown agent by its id', () => {
    expect(harnessAgentName('claude')).toBe('Claude Code')
    expect(harnessAgentName('codex')).toBe('Codex')
    expect(harnessAgentName('next-agent')).toBe('next-agent')
    expect(harnessLine({ agent: 'claude', model: 'claude-opus-5-5' })).toBe(
      'Claude Code · claude-opus-5-5'
    )
    expect(harnessLine({ agent: 'codex', model: 'gpt-5.5', effort: 'high' })).toBe(
      'Codex · gpt-5.5 · high'
    )
  })
})

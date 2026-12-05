import { describe, expect, it } from 'vitest'
import { AgentLaunch } from './agent-launch-params'

const BASE = { agent: 'claude', target: { kind: 'existing', worktree: 'wt-1' } }

describe('agent.launch resumeFrom', () => {
  const RESUME = { ...BASE, surface: 'chat', resumeFrom: { providerSessionId: 'claude-1' } }

  it('accepts a chat resume on an existing workspace', () => {
    expect(AgentLaunch.parse(RESUME).resumeFrom).toEqual({ providerSessionId: 'claude-1' })
  })

  it('refuses a resume that could start a fresh conversation or run elsewhere', () => {
    for (const params of [
      { ...RESUME, surface: undefined },
      { ...RESUME, surface: 'terminal' },
      { ...RESUME, prompt: { text: 'hi', delivery: 'submit' } },
      { ...RESUME, target: { kind: 'create-worktree', create: { repo: 'r' } } },
      { ...RESUME, resumeFrom: { providerSessionId: '' } }
    ]) {
      expect(AgentLaunch.safeParse(params).success, JSON.stringify(params)).toBe(false)
    }
  })
})

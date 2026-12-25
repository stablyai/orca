import { describe, expect, it } from 'vitest'
import { savedModelLabel } from './model-id-label'

describe('savedModelLabel', () => {
  it.each([
    ['claude', 'claude-opus-5-5', 'Opus 5.5'],
    ['claude', 'claude-opus-5-5[1m]', 'Opus 5.5 (1M context)'],
    ['claude-agent-teams', 'claude-opus-5-5', 'Opus 5.5'],
    ['claude', 'gateway-a/claude-opus-5-5', 'gateway-a/claude-opus-5-5'],
    ['claude', 'private-deploy-01', 'private-deploy-01'],
    ['codex', 'claude-opus-5-5', 'claude-opus-5-5']
  ])('%s names %s as %s', (agent, model, label) => {
    expect(savedModelLabel(agent, model)).toBe(label)
  })
})

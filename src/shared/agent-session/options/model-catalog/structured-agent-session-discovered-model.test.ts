import { describe, expect, it } from 'vitest'
import { discoveredModel } from './structured-agent-session-discovered-model'

describe('discoveredModel', () => {
  it('keeps an unprobed Copilot row unknown so picking it probes its efforts', () => {
    const row = { id: 'gpt-5.5', label: 'GPT-5.5', isDefault: false, efforts: [] }
    expect(discoveredModel({ ...row, effortsKnown: false }, false, 'copilot').effortsKnown).toBe(
      false
    )
  })
})

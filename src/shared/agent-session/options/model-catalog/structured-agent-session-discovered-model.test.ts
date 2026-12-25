import { describe, expect, it } from 'vitest'
import { discoveredModel } from './structured-agent-session-discovered-model'

describe('discoveredModel', () => {
  it('keeps an unprobed Copilot row unknown so picking it probes its efforts', () => {
    const row = { id: 'gpt-5.5', label: 'GPT-5.5', isDefault: false, efforts: [] }
    expect(discoveredModel({ ...row, effortsKnown: false }, false, 'copilot').effortsKnown).toBe(
      false
    )
  })

  it('keeps an unprobed Droid row unknown so its live switch menu can fill it', () => {
    const row = { id: 'claude-opus-5-6', label: 'Opus 5.6', isDefault: false, efforts: [] }
    expect(discoveredModel({ ...row, effortsKnown: false }, false, 'droid').effortsKnown).toBe(
      false
    )
  })
})

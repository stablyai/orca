import { describe, expect, it } from 'vitest'
import { discoveredModel } from './structured-agent-session-discovered-model'

describe('discoveredModel', () => {
  it.each(['copilot', 'hermes'] as const)(
    'keeps an unprobed %s row unknown so picking it probes its efforts',
    (agent) => {
      const row = { id: 'gpt-5.5', label: 'GPT-5.5', isDefault: false, efforts: [] }
      expect(discoveredModel({ ...row, effortsKnown: false }, false, agent).effortsKnown).toBe(
        false
      )
    }
  )
})

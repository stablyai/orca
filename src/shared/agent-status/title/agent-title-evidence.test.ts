import { describe, expect, it } from 'vitest'
import {
  collectAgentTitleEvidence,
  collectExplicitAgentTitleEvidence
} from './agent-title-evidence'
import { resolveExplicitTerminalTitleAgentType } from './terminal-title-agent-type'

describe('Kimchi title evidence', () => {
  it('attributes Kimchi-branded session titles to Kimchi, not Pi', () => {
    for (const title of ['Kimchi - task', 'Kimchi - action required', 'Kimchi ready']) {
      expect(resolveExplicitTerminalTitleAgentType(title)).toBe('kimchi')
      expect(collectExplicitAgentTitleEvidence(title).agent).toBe('kimchi')
    }
  })

  it('anchors Kimchi labels on the conservative evidence path too', () => {
    for (const title of ['Kimchi - action required', 'Kimchi ready']) {
      expect(collectAgentTitleEvidence(title).agent).toBe('kimchi')
    }
  })

  it('keeps Pi and OMP brands on their own agents', () => {
    expect(resolveExplicitTerminalTitleAgentType('Pi - task')).toBe('pi')
    expect(resolveExplicitTerminalTitleAgentType('OMP - task')).toBe('omp')
  })
})

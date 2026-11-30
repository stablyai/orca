import { describe, expect, it } from 'vitest'
import { terminalAgentExitOffer } from './terminal-agent-exit-offer'

describe('terminalAgentExitOffer', () => {
  it('offers nothing for a suspended agent, which a resume would run twice', () => {
    expect([148, 149, 150].map(terminalAgentExitOffer)).toEqual(['none', 'none', 'none'])
  })

  it('only offers after a clean exit or the user’s own Ctrl+C, on POSIX and Windows', () => {
    expect([0, null, 130, -1073741510, 3221225786].map(terminalAgentExitOffer)).toEqual([
      'offer',
      'offer',
      'offer',
      'offer',
      'offer'
    ])
  })

  it('asks after a kill or a failing exit', () => {
    expect([137, 139, 1].map(terminalAgentExitOffer)).toEqual(['ask', 'ask', 'ask'])
  })
})

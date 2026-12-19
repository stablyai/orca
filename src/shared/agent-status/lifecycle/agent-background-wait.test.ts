import { describe, expect, it } from 'vitest'
import { agentBackgroundWait, agentLeadTurnFailedUnderChildWork } from './agent-background-wait'
import type { AgentTurnOutcome } from './agent-turn-outcome'

function makeMonitoringRow(outcome?: AgentTurnOutcome) {
  return {
    state: 'working' as const,
    workingMode: 'monitoring' as const,
    mainAgent: {
      state: 'done' as const,
      ...(outcome ? { outcome } : {}),
      stateStartedAt: 1_700_000_000_000
    },
    backgroundCommands: ['npm run dev']
  }
}

describe('agentBackgroundWait', () => {
  it('returns the wait when the lead turn ended cleanly or without an outcome verdict', () => {
    expect(agentBackgroundWait(makeMonitoringRow('success'))).toEqual({
      since: 1_700_000_000_000,
      commands: ['npm run dev']
    })
    expect(agentBackgroundWait(makeMonitoringRow())).toEqual({
      since: 1_700_000_000_000,
      commands: ['npm run dev']
    })
  })

  it.each<AgentTurnOutcome>([
    'cancellation',
    'failure',
    'interruption',
    'superseded',
    'unconfirmed'
  ])('returns null when the lead turn ended uncleanly with outcome %s', (outcome) => {
    expect(agentBackgroundWait(makeMonitoringRow(outcome))).toBeNull()
  })

  it('does not treat an interrupted lead turn as both failed and waiting', () => {
    const row = makeMonitoringRow('interruption')
    expect(agentLeadTurnFailedUnderChildWork(row)).toEqual({ since: 1_700_000_000_000 })
    expect(agentBackgroundWait(row)).toBeNull()
  })
})

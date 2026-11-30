import { describe, expect, it } from 'vitest'
import { agentSessionFailureSentence } from '../../agent-session/failures/agent-session-failure-words'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../agent-session/failures/agent-session-failure'
import { structuredAgentSessionRefusalLine } from '../../agent-session/requests/structured-agent-session-turn-failure'
import { automationRunModelFailure } from './automation-run-model-failure'

const fact = (model?: string, agentUpdate?: string) =>
  agentSessionFailureFact('modelUnavailable', {
    detail: model ? providerDiagnostic(model, 'log') : undefined,
    agentUpdate
  })

describe('automationRunModelFailure', () => {
  it('reads the model a coded run recorded', () => {
    expect(
      automationRunModelFailure({
        error: 'anything',
        errorCode: 'agentModelUnavailable',
        errorParams: { model: 'model-x' }
      })
    ).toEqual({ model: 'model-x' })
    expect(
      automationRunModelFailure({ error: 'anything', errorCode: 'agentModelUnavailable' })
    ).toEqual({ model: null })
  })

  // The sentences main stored before the code, made the way main makes them.
  it('reads every sentence an older run stored for this failure', () => {
    const stored = [
      agentSessionFailureSentence(fact('model.x-1'), 'row'),
      structuredAgentSessionRefusalLine(fact('model.x-1'), 'Codex'),
      structuredAgentSessionRefusalLine(fact('model.x-1', '2.1.0'), 'Claude'),
      agentSessionFailureSentence(fact('model.x-1', '2.1.0'), 'row')
    ]
    for (const error of stored) {
      expect(automationRunModelFailure({ error: error ?? null })).toEqual({ model: 'model.x-1' })
    }
    expect(
      automationRunModelFailure({
        error: structuredAgentSessionRefusalLine(fact(), 'Codex') ?? null
      })
    ).toEqual({ model: null })
  })

  it('reads nothing from other sentences, newer codes, or no error', () => {
    const other = agentSessionFailureSentence(agentSessionFailureFact('notSignedIn'), 'row')
    expect(automationRunModelFailure({ error: other })).toBeNull()
    expect(automationRunModelFailure({ error: 'model-x is unavailable.' })).toBeNull()
    const stored = agentSessionFailureSentence(fact('model-x'), 'row')
    expect(automationRunModelFailure({ error: stored, errorCode: 'someNewerCode' })).toBeNull()
    expect(automationRunModelFailure({ error: null })).toBeNull()
  })
})

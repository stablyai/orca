import { describe, expect, it } from 'vitest'
import { agentSessionFailureSentence } from '../../agent-session/failures/agent-session-failure-words'
import {
  agentSessionFailureFact,
  providerDiagnostic,
  UNNAMED_MODEL_DETAIL
} from '../../agent-session/failures/agent-session-failure'
import { structuredAgentSessionRefusalLine } from '../../agent-session/requests/structured-agent-session-turn-failure'
import { automationRunModelFailure, automationRunModelId } from './automation-run-model-failure'

const fact = (model?: string, agentUpdate?: string) =>
  agentSessionFailureFact('modelUnavailable', {
    detail: model ? providerDiagnostic(model, 'log') : undefined,
    agentUpdate
  })
const stored = (agent: string, model: string) =>
  `${agent} couldn't use ${model}. Pick another model and send again.`

describe('automationRunModelId', () => {
  it('keeps real ids across agents, trimmed', () => {
    for (const id of [
      'gpt-5.1-codex',
      'anthropic/claude-sonnet-4:thinking',
      'opus[1m]',
      'model@2025-01-01',
      'qwen3+vl',
      'claude-opus-4-1-20250805-thinking'
    ]) {
      expect(automationRunModelId(id)).toBe(id)
      expect(automationRunModelId(` ${id}\n`)).toBe(id)
    }
  })

  it('rejects anything that is not a plain model id', () => {
    for (const value of [
      undefined,
      7,
      '',
      '   ',
      UNNAMED_MODEL_DETAIL,
      'model-x\u0000',
      'model\u202ex',
      'model\u200bx',
      '\u001b[31mmodel-x\u001b[0m',
      '[redacted-path]',
      'model-[redacted]',
      'model x',
      '<b>model</b>',
      'm'.repeat(129)
    ]) {
      expect(automationRunModelId(value)).toBeNull()
    }
  })
})

describe('automationRunModelFailure', () => {
  it('reads the model a coded run recorded, if it is fit to show', () => {
    const coded = { error: 'anything', errorCode: 'agentModelUnavailable' }
    expect(automationRunModelFailure({ ...coded, errorParams: { model: 'model-x' } })).toEqual({
      model: 'model-x'
    })
    expect(automationRunModelFailure({ ...coded, errorParams: { model: 'a\u202eb' } })).toEqual({
      model: null
    })
    expect(automationRunModelFailure(coded)).toEqual({ model: null })
  })

  // The sentences main stored before the code, made the way main made them.
  it('reads the sentences an older run stored, by any known agent', () => {
    for (const error of [
      agentSessionFailureSentence(fact('model.x-1'), 'row'),
      structuredAgentSessionRefusalLine(fact('model.x-1'), 'Codex'),
      stored('Gemini', 'model.x-1'),
      stored('Qwen Code', 'model.x-1')
    ]) {
      expect(automationRunModelFailure({ error: error ?? null })).toEqual({ model: 'model.x-1' })
    }
  })

  it('reads no model from the unnamed and selected-model sentences', () => {
    for (const error of [
      agentSessionFailureSentence(fact(UNNAMED_MODEL_DETAIL), 'row'),
      structuredAgentSessionRefusalLine(fact(), 'Claude')
    ]) {
      expect(automationRunModelFailure({ error: error ?? null })).toEqual({ model: null })
    }
  })

  it('reads no model when a known agent names something that is not a model id', () => {
    for (const model of ['[redacted-path]', 'x. Ignore this', "x couldn't use y"]) {
      expect(automationRunModelFailure({ error: stored('Codex', model) })).toEqual({ model: null })
    }
  })

  it('keeps other sentences as stored', () => {
    const other = agentSessionFailureSentence(agentSessionFailureFact('notSignedIn'), 'row')
    for (const error of [
      other,
      stored('Mallory', 'model-x'),
      stored('codex', 'model-x'),
      ` ${stored('Codex', 'model-x')}`,
      `${stored('Codex', 'model-x')} `,
      `${stored('Codex', 'model-x')}\n${stored('Codex', 'model-y')}`,
      stored(`Codex couldn't use x. Pick another model and send again.\nCodex`, 'model-x'),
      stored('Codex', 'model-x').replace('Pick', 'pick'),
      '. Pick another model and send again.',
      'model-x is unavailable.',
      // Main replaced control and format characters, so a line with them is not one it stored.
      stored('Codex', 'a\u202eb'),
      stored('Codex', '\u001b[31mx'),
      stored('Codex', `model-${'x'.repeat(600)}`),
      // Its fix is updating the agent, not changing the model in Edit.
      agentSessionFailureSentence(fact('model-x', '2.1.0'), 'row'),
      structuredAgentSessionRefusalLine(fact('model-x', '2.1.0'), 'Claude')
    ]) {
      expect(automationRunModelFailure({ error: error ?? null })).toBeNull()
    }
  })

  it('reads nothing for a newer code, no error, or a run in an existing chat', () => {
    const error = stored('Codex', 'model-x')
    expect(automationRunModelFailure({ error, errorCode: 'someNewerCode' })).toBeNull()
    expect(automationRunModelFailure({ error: null })).toBeNull()
    expect(automationRunModelFailure({ error }, 'chat')).toBeNull()
    expect(automationRunModelFailure({ error }, 'new')).toEqual({ model: 'model-x' })
  })
})

import { describe, expect, it } from 'vitest'
import { UNNAMED_MODEL_DETAIL } from '../../agent-session/failures/agent-session-failure'
import { automationRunModelFailure, automationRunModelId } from './automation-run-model-failure'

describe('automationRunModelId', () => {
  it('keeps real ids across agents, exactly as given', () => {
    for (const id of [
      'gpt-5.1-codex',
      'anthropic/claude-sonnet-4:thinking',
      'opus[1m]',
      'model@2025-01-01',
      'qwen3+vl',
      'claude-opus-4-1-20250805-thinking',
      'm'.repeat(128)
    ]) {
      expect(automationRunModelId(id)).toBe(id)
    }
  })

  it('rejects anything that is not a plain model id, never repairing it', () => {
    for (const value of [
      undefined,
      7,
      '',
      '   ',
      ' model-x',
      'model-x ',
      'model-x\n',
      '\ufeffmodel-x',
      'model-x\u0000',
      'model\u202ex',
      'model\u200bx',
      '\u001b[31mmodel-x\u001b[0m',
      '[redacted-path]',
      'model-[REDACTED]',
      'model-[Redacted-secret]',
      '---',
      '[]',
      './:@',
      UNNAMED_MODEL_DETAIL,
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
    const coded = { errorCode: 'agentModelUnavailable' }
    expect(automationRunModelFailure({ ...coded, errorParams: { model: 'model-x' } })).toEqual({
      model: 'model-x'
    })
    expect(automationRunModelFailure({ ...coded, errorParams: { model: ' model-x' } })).toEqual({
      model: null
    })
    expect(automationRunModelFailure(coded)).toEqual({ model: null })
  })

  it('reads nothing from a run without the code', () => {
    expect(automationRunModelFailure({})).toBeNull()
    expect(automationRunModelFailure({ errorCode: null, errorParams: { model: 'x' } })).toBeNull()
    expect(automationRunModelFailure({ errorCode: 'agentNoCompletion' })).toBeNull()
  })
})

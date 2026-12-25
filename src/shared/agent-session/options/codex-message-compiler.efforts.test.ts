import { describe, expect, test } from 'vitest'
import {
  compileCodexMessageOptions,
  normalizeCodexMessageOptions,
  type CodexMessageCompilerInputs
} from './codex-message-compiler'

function compilerInputs(models: CodexMessageCompilerInputs['models']): CodexMessageCompilerInputs {
  return {
    active: { model: 'gpt-6.3-astra' },
    activeInput: {},
    defaults: {},
    models,
    listedServiceTiers: ['priority', 'fast'],
    reportedServiceTier: null
  }
}

describe('codex effort validation against live model catalog', () => {
  test('clamps an unlisted saved effort to the nearest supported level', () => {
    const input = compilerInputs([
      { id: 'gpt-6.3-astra', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }
    ])

    expect(
      normalizeCodexMessageOptions(input, { model: 'gpt-6.3-astra', effort: 'minimal' })
    ).toEqual({ model: 'gpt-6.3-astra', effort: 'low' })
    expect(
      compileCodexMessageOptions(input, { model: 'gpt-6.3-astra', effort: 'minimal' })
    ).toEqual({ model: 'gpt-6.3-astra', effort: 'low' })
    expect(
      normalizeCodexMessageOptions(
        compilerInputs([{ id: 'gpt-6.3-astra', efforts: ['low', 'medium', 'high'] }]),
        { model: 'gpt-6.3-astra', effort: 'max' }
      )
    ).toEqual({ model: 'gpt-6.3-astra', effort: 'high' })
  })

  test('keeps a saved effort that the model lists', () => {
    const input = compilerInputs([
      { id: 'gpt-6.3-astra', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }
    ])

    expect(normalizeCodexMessageOptions(input, { model: 'gpt-6.3-astra', effort: 'high' })).toEqual(
      { model: 'gpt-6.3-astra', effort: 'high' }
    )
  })

  test('preserves effort verbatim when the model row has no effort list', () => {
    expect(
      normalizeCodexMessageOptions(compilerInputs([{ id: 'gpt-6.3-astra' }]), {
        model: 'gpt-6.3-astra',
        effort: 'minimal'
      })
    ).toEqual({ model: 'gpt-6.3-astra', effort: 'minimal' })
    expect(
      normalizeCodexMessageOptions(compilerInputs([{ id: 'gpt-6.3-astra', efforts: [] }]), {
        model: 'gpt-6.3-astra',
        effort: 'minimal'
      })
    ).toEqual({ model: 'gpt-6.3-astra', effort: 'minimal' })
  })

  test('keeps serviceTier reconciliation working alongside effort clamping', () => {
    const input = compilerInputs([
      {
        id: 'gpt-6.3-astra',
        efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        serviceTiers: ['fast']
      }
    ])

    expect(
      normalizeCodexMessageOptions(input, {
        model: 'gpt-6.3-astra',
        effort: 'minimal',
        serviceTier: 'priority'
      })
    ).toEqual({ model: 'gpt-6.3-astra', effort: 'low', serviceTier: 'default' })
  })
})

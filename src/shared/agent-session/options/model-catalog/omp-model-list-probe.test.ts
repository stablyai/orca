import { describe, expect, it } from 'vitest'
import { parseExtraAgentArgs } from '../../../agent-launch/startup/automation-extra-agent-args'
import { OMP_SESSION_OPTION_CATALOG } from '../catalog-providers/agent-session-option-catalog-omp'
import { OMP_THINKING_LEVELS } from '../reconciliation/structured-agent-session-effective-effort'
import { parseOmpModelList } from './omp-model-list-probe'

const listing = (models: unknown[]): string => JSON.stringify({ models })

describe('omp model list probe', () => {
  it('asks omp for its machine-readable listing', () => {
    expect(parseOmpModelList(listing([]))).toEqual([])
  })

  it("fills each row's thinking ladder, and leaves a row that states none without one", () => {
    expect(
      parseOmpModelList(
        listing([
          {
            provider: 'deepseek',
            id: 'v4-pro',
            name: 'DeepSeek V4 Pro',
            thinking: ['low', 'high', 'max']
          },
          { provider: 'minimax-cn', id: 'M3', name: 'MiniMax M3' }
        ])
      )
    ).toEqual([
      {
        id: 'deepseek/v4-pro',
        label: 'DeepSeek V4 Pro',
        description: 'deepseek',
        thinkingLevels: [
          { id: 'low', label: 'Low' },
          { id: 'high', label: 'High' },
          { id: 'max', label: 'Max' }
        ]
      },
      { id: 'minimax-cn/M3', label: 'MiniMax M3', description: 'minimax-cn' }
    ])
  })

  it('keeps only non-blank string levels from a ladder', () => {
    const [model] = parseOmpModelList(
      listing([{ provider: 'acme', id: 'x', thinking: ['low', '', '   ', 7, null, 'max'] }])
    )
    expect(model?.thinkingLevels).toEqual([
      { id: 'low', label: 'Low' },
      { id: 'max', label: 'Max' }
    ])
  })

  it('ignores a ladder that is not an array', () => {
    const [model] = parseOmpModelList(listing([{ provider: 'acme', id: 'x', thinking: 'low' }]))
    expect(model?.thinkingLevels).toBeUndefined()
  })

  it('keeps one entry per level when a listing repeats one', () => {
    const [model] = parseOmpModelList(
      listing([{ provider: 'acme', id: 'x', thinking: ['low', 'low', 'high'] }])
    )
    expect(model?.thinkingLevels).toEqual([
      { id: 'low', label: 'Low' },
      { id: 'high', label: 'High' }
    ])
  })

  it('keeps the context window beside a ladder', () => {
    const [model] = parseOmpModelList(
      listing([{ provider: 'acme', id: 'x', contextWindow: 200000, thinking: ['high'] }])
    )
    expect(model).toEqual({
      id: 'acme/x',
      label: 'Acme X',
      description: 'acme',
      contextWindowTokens: 200000,
      thinkingLevels: [{ id: 'high', label: 'High' }]
    })
  })

  it('keeps a level outside the documented set with its own text', () => {
    // A host may ship a level OMP has not documented yet; the picker shows what the host said.
    const [model] = parseOmpModelList(listing([{ provider: 'acme', id: 'x', thinking: ['none'] }]))
    expect(model?.thinkingLevels).toEqual([{ id: 'none', label: 'none' }])
  })
})

describe('omp session option catalog', () => {
  const parseCatalog = OMP_SESSION_OPTION_CATALOG.listModels!.parse

  const effortValues = (
    options: readonly { id: string; kind: { type: string; choices?: { value: string }[] } }[]
  ) =>
    options.find((option) => option.id === 'effort')?.kind.type === 'select'
      ? options
          .find((option) => option.id === 'effort')!
          .kind.choices!.map((choice) => choice.value)
      : undefined

  it("bounds a listed model's effort menu by that model's own ladder", () => {
    const [model] = parseCatalog(
      listing([{ provider: 'acme', id: 'x', name: 'Acme X', thinking: ['low', 'high'] }])
    )
    expect(effortValues(model!.options)).toEqual(['low', 'high'])
  })

  it('still offers every level to a listed row that states no ladder', () => {
    const [model] = parseCatalog(listing([{ provider: 'acme', id: 'x', name: 'Acme X' }]))
    expect(effortValues(model!.options)).toEqual([
      'off',
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
      'auto'
    ])
  })

  it('offers every level to a model id no listing carries', () => {
    const options = OMP_SESSION_OPTION_CATALOG.unknownModelOptions!
    expect(effortValues(options)).toEqual([
      'off',
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
      'auto'
    ])
  })
})

describe('omp thinking level vocabulary', () => {
  // The set `omp --help` documents for --thinking, in the order it lists them.
  it('matches the levels OMP itself documents', () => {
    expect(OMP_THINKING_LEVELS).toEqual([
      'off',
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
      'auto'
    ])
  })
})

describe('omp extra agent args', () => {
  it('accepts a --thinking level OMP lists', () => {
    expect(parseExtraAgentArgs({ agent: 'omp', extraAgentArgs: '--thinking high' })).toEqual({
      ok: true,
      tokens: ['--thinking', 'high'],
      kinds: new Set(['effort'])
    })
  })

  it('rejects a --thinking level OMP does not list', () => {
    const parsed = parseExtraAgentArgs({ agent: 'omp', extraAgentArgs: '--thinking bogus' })
    expect(parsed.ok).toBe(false)
    expect(parsed.ok === false && parsed.errorCode).toBe('invalid')
  })

  // OMP reads `--flag value`, so the equals spelling must split for both of its flags.
  it('splits the equals spelling of --model the way it splits --thinking', () => {
    expect(parseExtraAgentArgs({ agent: 'omp', extraAgentArgs: '--model=acme/x' })).toEqual({
      ok: true,
      tokens: ['--model', 'acme/x'],
      kinds: new Set(['model'])
    })
    expect(parseExtraAgentArgs({ agent: 'omp', extraAgentArgs: '--thinking=high' })).toEqual({
      ok: true,
      tokens: ['--thinking', 'high'],
      kinds: new Set(['effort'])
    })
  })
})

import { describe, expect, it } from 'vitest'
import { filterOmpModelsByEnabledModels } from '../../../../main/text-generation/models/omp-enabled-models-filter'
import { parseOmpEnabledModels } from './omp-model-list-probe'

const CLIMMER = 'Muse-Glimmer-1.5-30B-STQ-2.50bpw-Attn3.00'
const DORY = 'nvidia/NVIDIA-Nemotron-Labs-Dory2.0-4B-NVFP4'
const OTHER = 'anthropic/claude-other'

const MODELS = [CLIMMER, DORY, OTHER].map((id) => ({ id, label: id }))

const wrap = (value: unknown) => JSON.stringify({ value })

describe('parseOmpEnabledModels', () => {
  it('accepts plain string patterns', () => {
    expect(parseOmpEnabledModels(wrap([CLIMMER, DORY]))).toEqual([CLIMMER, DORY])
  })

  it('accepts scoped object entries with a non-empty scope', () => {
    expect(
      parseOmpEnabledModels(
        wrap([
          { pattern: CLIMMER, scope: 'project' },
          { model: DORY, scope: ['global'] }
        ])
      )
    ).toEqual([CLIMMER, DORY])
  })

  it('returns null (full list preserved) when scope is absent', () => {
    expect(parseOmpEnabledModels(wrap([{ pattern: CLIMMER }]))).toBeNull()
  })

  it('returns null when scope is empty', () => {
    expect(parseOmpEnabledModels(wrap([{ pattern: CLIMMER, scope: '' }]))).toBeNull()
    expect(parseOmpEnabledModels(wrap([{ pattern: CLIMMER, scope: [] }]))).toBeNull()
    expect(parseOmpEnabledModels(wrap([{ pattern: CLIMMER, scope: '  ' }]))).toBeNull()
  })

  it('returns null for malformed values', () => {
    expect(parseOmpEnabledModels('not json')).toBeNull()
    expect(parseOmpEnabledModels(wrap('x'))).toBeNull()
    expect(parseOmpEnabledModels(wrap([42]))).toBeNull()
  })
})

describe('enabledModels filtering', () => {
  it('keeps only the two enabled models', () => {
    expect(filterOmpModelsByEnabledModels(MODELS, [CLIMMER, DORY]).map((m) => m.id)).toEqual([
      CLIMMER,
      DORY
    ])
  })

  it('preserves the full list when no patterns are present', () => {
    expect(filterOmpModelsByEnabledModels(MODELS, [])).toEqual(MODELS)
  })

  it('preserves the full list when parsing yields null (scope absent/empty)', () => {
    const patterns = parseOmpEnabledModels(wrap([{ pattern: CLIMMER, scope: '' }])) ?? []
    expect(filterOmpModelsByEnabledModels(MODELS, patterns)).toEqual(MODELS)
  })
})

import { describe, expect, it } from 'vitest'
import { modelPickerSections } from './legacy-agent-models'

const CLAUDE_MODELS = [
  { id: 'claude-opus-5-5', resolvedModel: 'claude-opus-5-5', isDefault: true },
  { id: 'opus', resolvedModel: 'claude-opus-5-5' },
  { id: 'opusplan', resolvedModel: 'claude-opus-5-5' },
  { id: 'claude-sonnet-4-5', resolvedModel: 'claude-sonnet-4-5' }
] as const

const CODEX_MODELS = [
  { id: 'gpt-6-sol' },
  { id: 'gpt-6.2-sol', isDefault: true },
  { id: 'gpt-5-mini' }
] as const

describe('modelPickerSections', () => {
  it('hides covered aliases unless current, folds legacy rows while browsing, and expands them on demand', () => {
    const collapsed = modelPickerSections({
      agent: 'claude',
      models: CLAUDE_MODELS,
      current: 'claude-opus-5-5',
      expanded: false
    })
    expect(collapsed.rows.map((row) => row.id)).toEqual(['claude-opus-5-5', 'claude-sonnet-4-5'])
    expect(collapsed.legacy).toEqual({ rows: [], count: 1 })

    const expanded = modelPickerSections({
      agent: 'claude',
      models: CLAUDE_MODELS,
      current: 'opus',
      expanded: true
    })
    expect(expanded.rows.map((row) => row.id)).toEqual([
      'claude-opus-5-5',
      'opus',
      'claude-sonnet-4-5'
    ])
    expect(expanded.legacy?.count).toBe(1)
    expect(expanded.legacy?.rows.map((row) => ({ id: row.id, legacy: row.legacy }))).toEqual([
      { id: 'opusplan', legacy: true }
    ])
  })

  it('orders legacy rows last with legacy: true and drops the fold when searching', () => {
    const searched = modelPickerSections({
      agent: 'codex',
      models: CODEX_MODELS,
      query: 'gpt',
      expanded: false
    })
    expect(searched.legacy).toBeNull()
    expect(searched.rows.map((row) => ({ id: row.id, legacy: row.legacy }))).toEqual([
      { id: 'gpt-6.2-sol', legacy: undefined },
      { id: 'gpt-6-sol', legacy: true },
      { id: 'gpt-5-mini', legacy: true }
    ])
  })

  it('agrees between raw agent classification and pre-classified picker choices', () => {
    const raw = modelPickerSections({
      agent: 'codex',
      models: CODEX_MODELS,
      query: 'gpt'
    })
    const preclassified = modelPickerSections({
      models: [
        { value: 'gpt-6-sol', legacy: true as const },
        { value: 'gpt-6.2-sol' },
        { value: 'gpt-5-mini', isLegacy: true as const }
      ],
      query: 'gpt'
    })
    expect(preclassified.rows.map((row) => ({ id: row.value, legacy: row.legacy }))).toEqual(
      raw.rows.map((row) => ({ id: row.id, legacy: row.legacy }))
    )
    expect(preclassified.legacy).toBeNull()
  })

  it('counts collapsed legacy rows without cloning them', () => {
    let labelReads = 0
    const collapsedLegacy = {
      id: 'gpt-6-sol',
      isLegacy: true as const,
      get label() {
        labelReads += 1
        return 'GPT 6 Sol'
      }
    }
    const collapsed = modelPickerSections({
      models: [{ id: 'gpt-6.2-sol', label: 'GPT 6.2 Sol' }, collapsedLegacy],
      expanded: false
    })
    expect(collapsed.legacy).toEqual({ rows: [], count: 1 })
    expect(labelReads).toBe(0)

    const expanded = modelPickerSections({
      models: [{ id: 'gpt-6.2-sol', label: 'GPT 6.2 Sol' }, collapsedLegacy],
      expanded: true
    })
    expect(expanded.legacy?.rows).toHaveLength(1)
    expect(labelReads).toBe(1)
  })
})

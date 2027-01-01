import { describe, expect, it } from 'vitest'
import { discoveredModel } from './structured-agent-session-discovered-model'

const efforts = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' }
]

const model = (id: string, defaultEffort: string) => ({
  id,
  label: id,
  isDefault: true,
  efforts,
  defaultEffort
})

describe('discovered model effort options', () => {
  it('falls back after filtering unsupported Grok Low and preserves supported CLI defaults', () => {
    const grokEffort = discoveredModel(model('grok-4.7', 'low'), false, 'grok').options[0]!
    expect(grokEffort.kind).toMatchObject({ type: 'select', defaultValue: 'medium' })
    expect(grokEffort.kind).not.toHaveProperty('defaultIsCliDefault')
    expect(grokEffort.kind.type === 'select' && grokEffort.kind.choices).toEqual([
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' }
    ])

    const cursorEffort = discoveredModel(model('cursor-model', 'low'), false, 'cursor').options[0]!
    expect(cursorEffort.kind).toMatchObject({
      type: 'select',
      defaultValue: 'low',
      defaultIsCliDefault: true
    })
  })
})

import { describe, expect, it } from 'vitest'
import { groupModelChoices } from './model-choice-groups'

describe('groupModelChoices', () => {
  it('keeps first-seen group order and collapses flat rows into one ungrouped section', () => {
    const sections = groupModelChoices([
      { id: 'm1', group: { id: 'a', label: 'A' } },
      { id: 'm2' },
      { id: 'm3', group: { id: 'b', label: 'B' } },
      { id: 'm4', group: { id: 'a', label: 'A Renamed' } }
    ])
    expect(sections.map((section) => section.group)).toEqual([
      { id: 'a', label: 'A' },
      null,
      { id: 'b', label: 'B' }
    ])
    expect(sections.map((section) => section.choices.map((choice) => choice.id))).toEqual([
      ['m1', 'm4'],
      ['m2'],
      ['m3']
    ])
  })

  it('returns no sections for an empty list', () => {
    expect(groupModelChoices([])).toEqual([])
  })
})

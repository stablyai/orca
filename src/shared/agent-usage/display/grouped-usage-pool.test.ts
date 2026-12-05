import { expect, it } from 'vitest'
import {
  createPoolGroupLabelIndex,
  formatPoolGroupLabel,
  type UsagePoolSibling
} from './grouped-usage-pool'

it('matches exact group collision semantics in O(1) lookup via createPoolGroupLabelIndex', () => {
  const buckets: UsagePoolSibling[] = [
    { name: 'Gemini models · 5h', group: 'Gemini models' },
    { name: 'Gemini models · Weekly', group: 'Gemini models' },
    { name: 'Claude and GPT models', group: 'Claude and GPT models' },
    { name: 'Alpha models', group: 'Alpha models' },
    { name: 'Alpha', group: 'Alpha' },
    { name: 'Beta and Gamma', group: 'Beta and Gamma' },
    { name: 'Beta/Gamma models', group: 'Beta/Gamma models' },
    { name: 'Unnamed bucket', group: '' },
    { name: 'Non-string group', group: 42 }
  ]

  const index = createPoolGroupLabelIndex(buckets)
  const queries = [
    'Gemini models',
    'Claude and GPT models',
    'Alpha models',
    'Alpha',
    'Beta and Gamma',
    'Beta/Gamma models',
    // Group absent from buckets whose shortened form collides with an existing bucket group.
    'Gemini'
  ]

  expect(queries.map((group) => formatPoolGroupLabel(group, index))).toEqual([
    'Gemini',
    'Claude/GPT',
    'Alpha models',
    'Alpha',
    'Beta and Gamma',
    'Beta/Gamma models',
    'Gemini'
  ])

  for (const group of queries) {
    expect(formatPoolGroupLabel(group, index)).toBe(formatPoolGroupLabel(group, buckets))
  }
})

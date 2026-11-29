import { describe, expect, it } from 'vitest'
import {
  botItemPickedReplies,
  botItemPickedLabels,
  botItemPicksText,
  botItemQuestionLine
} from './bot-item-ask'

const replies = [
  { label: 'A', recommended: false },
  { label: 'C', recommended: true },
  { label: 'B', recommended: false }
]

describe('botItemQuestionLine', () => {
  it('skips a leading line that is only a Markdown mark', () => {
    expect(botItemQuestionLine('##\n\n**Merge** `__init__` now?')).toBe('Merge __init__ now?')
  })
})

describe('botItemPicksText', () => {
  it('joins checked labels in the agent order, not the check order', () => {
    expect(botItemPicksText(replies, new Set(['C', 'A']))).toBe('A, C')
  })

  it('is empty when nothing is checked', () => {
    expect(botItemPicksText(replies, new Set())).toBe('')
  })
})

describe('botItemPickedLabels', () => {
  it('reads a held answer back as its checks, in the agent order', () => {
    expect([...botItemPickedLabels(replies, 'A, C')!]).toEqual(['A', 'C'])
  })

  it('round-trips whatever botItemPicksText wrote', () => {
    const checked = new Set(['B', 'C'])
    expect([...botItemPickedLabels(replies, botItemPicksText(replies, checked))!]).toEqual([
      'C',
      'B'
    ])
  })

  it('takes a label that itself holds ", "', () => {
    const odd = [
      { label: 'Retry, then skip', recommended: false },
      { label: 'Stop', recommended: false }
    ]
    expect([...botItemPickedLabels(odd, 'Retry, then skip, Stop')!]).toEqual([
      'Retry, then skip',
      'Stop'
    ])
  })

  it('uses the offered order to resolve an ambiguous comma label in both readers', () => {
    for (const labels of [
      ['A', 'B', 'A, B'],
      ['A, B', 'A', 'B']
    ]) {
      const options = labels.map((label) => ({ label, recommended: false }))
      const expected = labels[0] === 'A' ? ['A', 'B'] : ['A, B']
      const shape = {
        body: '',
        decisions: [{ question: 'Pick?', multi: true as const, replies: options }]
      }
      expect([...botItemPickedLabels(options, 'A, B')!]).toEqual(expected)
      expect(botItemPickedReplies(shape, { text: 'A, B' })[0]?.map(({ label }) => label)).toEqual(
        expected
      )
    }
  })

  it('backs off a label that is another label’s prefix', () => {
    const odd = [
      { label: 'Retry', recommended: false },
      { label: 'Retry, then skip', recommended: false },
      { label: 'Stop', recommended: false }
    ]
    expect([...botItemPickedLabels(odd, 'Retry, then skip')!]).toEqual(['Retry, then skip'])
    expect([...botItemPickedLabels(odd, 'Retry, Stop')!]).toEqual(['Retry', 'Stop'])
    expect(botItemPickedLabels(odd, 'Retry, then skip, note')).toBeNull()
  })

  it('is null once the answer carries words of its own', () => {
    expect(botItemPickedLabels(replies, 'A, also rename it')).toBeNull()
    expect(botItemPickedLabels(replies, 'A, A')).toBeNull()
  })
})

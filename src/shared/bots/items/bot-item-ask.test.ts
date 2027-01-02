import { describe, expect, it } from 'vitest'
import {
  botItemLineNeedsItemPage,
  botItemPickedReplies,
  botItemPicksText,
  botItemQuestionLine,
  botItemSplitMultiAnswer
} from './bot-item-ask'

describe('botItemQuestionLine', () => {
  it('keeps the persisted answer-line head byte-identical to earlier builds', () => {
    expect(botItemQuestionLine('Rename *update_config*?')).toBe('Rename *update_config*?')
    expect(botItemQuestionLine('Keep `__init__.py` as *the_entry*?')).toBe(
      'Keep __init__.py as *the_entry*?'
    )
    expect(botItemQuestionLine('Is _2 * 3 = 6_ right?')).toBe('Is 2  3 = 6_ right?')
    expect(botItemQuestionLine('Use _*both*_ here?')).toBe('Use _*both*_ here?')
    expect(botItemQuestionLine('> - Ship it?')).toBe('- Ship it?')
    expect(botItemQuestionLine('- > Ship it?')).toBe('> Ship it?')
    expect(botItemQuestionLine('> - Remove `__init__`?')).toBe('- Remove __init__?')
    expect(botItemQuestionLine('> [!IMPORTANT]\n> Ship it?')).toBe('[!IMPORTANT]')
  })
})

describe('multi-select label codec', () => {
  const replies = [
    { label: 'A', recommended: false },
    { label: 'C', recommended: true },
    { label: 'B', recommended: false }
  ]

  it('joins checked labels in agent order with optional Other text and round-trips cleanly', () => {
    expect(botItemPicksText(replies, new Set(['B', 'A']))).toBe('A, B')
    expect(botItemPicksText(replies, new Set(['B', 'A']), '  extra note  ')).toBe(
      'A, B, extra note'
    )
    expect(botItemPicksText(replies, new Set())).toBe('')

    const pure = botItemSplitMultiAnswer(replies, 'A, B')
    expect([...pure.labels]).toEqual(['A', 'B'])
    expect(pure.other).toBe('')

    const mixed = botItemSplitMultiAnswer(replies, 'A, B, extra note')
    expect([...mixed.labels]).toEqual(['A', 'B'])
    expect(mixed.other).toBe('extra note')
  })

  it('round-trips a moved multi-select answer without duplicating its checked picks', () => {
    const combined = botItemPicksText(replies, new Set(['A', 'B']), 'extra note')
    expect(combined).toBe('A, B, extra note')
    const split = botItemSplitMultiAnswer(replies, combined)
    expect([...split.labels]).toEqual(['A', 'B'])
    expect(split.other).toBe('extra note')
    expect(botItemPicksText(replies, split.labels, split.other)).toBe(combined)
  })

  it('sends only a multi-question line without options to the item page', () => {
    const single = { body: '', decisions: [{ question: 'Why?', replies: [] }] }
    const multi = {
      body: '',
      decisions: [
        { question: 'Which?', replies: [{ label: 'A', recommended: false }] },
        { question: 'Why?', replies: [] }
      ]
    }
    expect(botItemLineNeedsItemPage(single, 0)).toBe(false)
    expect(botItemLineNeedsItemPage(multi, 0)).toBe(false)
    expect(botItemLineNeedsItemPage(multi, 1)).toBe(true)
  })

  it('handles exact comma labels, prefix backtracking, and duplicates', () => {
    const odd = [
      { label: 'A', recommended: false },
      { label: 'B', recommended: false },
      { label: 'A, B', recommended: false },
      { label: 'Retry', recommended: false },
      { label: 'Retry, then skip', recommended: false },
      { label: 'Stop', recommended: false }
    ]
    const shape = {
      body: '',
      decisions: [{ question: 'Pick?', multi: true as const, replies: odd }]
    }
    // Single exact option label wins over splitting into two earlier options.
    expect([...botItemSplitMultiAnswer(odd, 'A, B').labels]).toEqual(['A, B'])
    expect(botItemPickedReplies(shape, { text: 'A, B' })[0]?.map(({ label }) => label)).toEqual([
      'A, B'
    ])
    // Prefix backtracking + trailing Other text.
    const mixed = botItemSplitMultiAnswer(odd, 'Retry, then skip, extra note')
    expect([...mixed.labels]).toEqual(['Retry, then skip'])
    expect(mixed.other).toBe('extra note')
    // Duplicate labels are not recognized as valid option picks.
    expect(botItemPickedReplies(shape, { text: 'Stop, Stop' })[0]).toEqual([])
  })
})

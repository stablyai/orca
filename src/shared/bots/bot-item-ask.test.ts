import { describe, expect, it } from 'vitest'
import {
  botItemLineHeads,
  botItemPickedReplies,
  botItemPicksText,
  botItemQuestionDisplayLine,
  botItemQuestionLine,
  botItemSplitMultiAnswer
} from './bot-item-ask'

describe('botItemQuestionLine', () => {
  it('skips a leading line that is only a Markdown mark', () => {
    expect(botItemQuestionLine('##\n\n**Merge** `__init__` now?')).toBe('Merge __init__ now?')
  })

  it('keeps the persisted answer-line head byte-identical to earlier builds', () => {
    expect(botItemQuestionLine('Rename *update_config*?')).toBe('Rename *update_config*?')
    expect(botItemQuestionLine('Keep `__init__.py` as *the_entry*?')).toBe(
      'Keep __init__.py as *the_entry*?'
    )
    expect(botItemQuestionLine('Is _2 * 3 = 6_ right?')).toBe('Is 2  3 = 6_ right?')
    expect(botItemQuestionLine('Use _*both*_ here?')).toBe('Use _*both*_ here?')
  })

  it('keeps the single-backtick code-span head for padded and multi-backtick spans', () => {
    expect(botItemQuestionLine('Use ` npm ` here?')).toBe('Use  npm  here?')
    expect(botItemQuestionLine('Run `` `git status` `` now?')).toBe('Run  git status  now?')
    expect(botItemQuestionLine('Use ` *foo* ` here?')).toBe('Use  *foo*  here?')
  })

  it('keeps the durable head unchanged for visual directives and avoids title collisions', () => {
    const directive = '::orca-visual{file="chart.html" title="Proceed?"}'
    expect(botItemQuestionLine(directive)).toBe(directive)
    expect(
      botItemQuestionLine('::orca-visual{file="chart.html" title="Keep `__init__.py`?"}')
    ).toBe('::orca-visual{file="chart.html" title="Keep __init__.py?"}')

    const shape = {
      body: '',
      decisions: [
        { question: directive, replies: [{ label: 'Yes', recommended: false }] },
        { question: 'Proceed?', replies: [{ label: 'Yes', recommended: false }] }
      ]
    }
    expect(botItemLineHeads(shape, 'Proceed? → Yes')).toEqual([undefined, 'Proceed? →'])
    expect(botItemPickedReplies(shape, { text: 'Proceed? → Yes' })).toEqual([
      [],
      [{ label: 'Yes', recommended: false }]
    ])
  })
})

describe('botItemQuestionDisplayLine', () => {
  it('returns literal visual directive titles without Markdown stripping', () => {
    expect(botItemQuestionDisplayLine('::orca-visual{file="chart.html" title="1. Revenue"}')).toBe(
      '1. Revenue'
    )
    expect(
      botItemQuestionDisplayLine('::orca-visual{file="chart.html" title="Keep `__init__.py`?"}')
    ).toBe('Keep `__init__.py`?')
    expect(botItemQuestionDisplayLine('::orca-visual{file="chart.html"}')).toBe('chart.html')
    expect(
      botItemQuestionDisplayLine('##\n\n::orca-visual{file="chart.html" title="Weekly Latency"}')
    ).toBe('Weekly Latency')
    expect(botItemQuestionDisplayLine('##\n\n**Merge** `__init__` now?')).toBe(
      'Merge __init__ now?'
    )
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

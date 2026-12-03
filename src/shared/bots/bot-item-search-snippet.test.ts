import { expect, it } from 'vitest'
import { itemSearchSnippet, itemSearchWords } from '../../main/bots/bot-items-search'
import { botItemSearchSnippetMark } from './bot-item-search-snippet'

// Round trip through the host's own snippet: its 【】 pair comes off whole and the range covers exactly the
// words it matched, though prose writes 【】 too and the words' case and spacing differ from the query's.
it('unmarks the words the host marked and nothing else', () => {
  const cases: [body: string, query: string][] = [
    ['【审核】已进入审核队列：节点 X', '审核队'],
    ['See 【review queue】 notes for the release', 'review queue'],
    ['Ship PR #127 after the Review Queue lands', 'review  queue'],
    ['Nothing in this comment says it', 'absent words']
  ]
  for (const [body, query] of cases) {
    const words = itemSearchWords(query)
    const snippet = itemSearchSnippet(body, words)
    const { text, ranges } = botItemSearchSnippetMark(snippet, query)
    if (!body.toLowerCase().includes(words.toLowerCase())) {
      expect({ text, ranges }).toEqual({ text: snippet, ranges: [] })
      continue
    }
    expect(ranges).toHaveLength(1)
    const [{ start, end }] = ranges
    expect(text.slice(start, end).toLowerCase()).toBe(words.toLowerCase())
    expect(`${text.slice(0, start)}【${text.slice(start, end)}】${text.slice(end)}`).toBe(snippet)
  }
})

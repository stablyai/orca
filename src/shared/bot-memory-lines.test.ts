import { describe, expect, it } from 'vitest'
import { addBotMemoryFact, editBotMemoryFact, parseBotMemoryFacts } from './bot-memory-lines'

describe('bot memory fence parsing', () => {
  it('does not treat an inline multi-backtick code span as an unclosed code fence', () => {
    const memory = [
      '```yarn dev``` starts the local server',
      '- 2026-12-05 Production deploys use main'
    ].join('\n')
    expect(parseBotMemoryFacts(memory)).toEqual([
      {
        line: 0,
        date: null,
        text: '```yarn dev``` starts the local server',
        source: null
      },
      {
        line: 1,
        date: '2026-12-05',
        text: 'Production deploys use main',
        source: null
      }
    ])
  })
})

describe('bot memory separator defusing on owner writes', () => {
  it('defuses source-separator lookalikes in addBotMemoryFact without spoofing source or colliding on prefix', () => {
    const initial = '- 2026-12-05 Migrate\n'
    const updated = addBotMemoryFact(initial, 'Migrate · from: v1 to v2', '2026-12-05')

    expect(parseBotMemoryFacts(updated)).toEqual([
      {
        line: 0,
        date: '2026-12-05',
        text: 'Migrate - from: v1 to v2',
        source: null
      },
      {
        line: 1,
        date: '2026-12-05',
        text: 'Migrate',
        source: null
      }
    ])
  })

  it('defuses source-separator lookalikes in editBotMemoryFact while keeping existing source', () => {
    const initial = '- 2026-12-05 Original note · from: Slack, Dana\n'
    const [fact] = parseBotMemoryFacts(initial)
    const updated = editBotMemoryFact(initial, fact!, 'Migrate · from: v1 to v2')

    expect(parseBotMemoryFacts(updated)).toEqual([
      {
        line: 0,
        date: '2026-12-05',
        text: 'Migrate - from: v1 to v2',
        source: 'Slack, Dana'
      }
    ])
  })
})

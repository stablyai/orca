import { describe, expect, it } from 'vitest'
import {
  addBotMemoryFact,
  applyBotMemoryChange,
  editBotMemoryFact,
  parseBotMemoryFacts,
  tagBotMemoryChanges
} from './bot-memory-lines'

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

describe('bot memory interior spacing', () => {
  it('preserves interior spaces and tabs across add, edit, and tag while keeping collapsed deduplication', () => {
    const added = addBotMemoryFact('', 'echo   hi\tthere', '2026-12-05')
    expect(added).toBe('- 2026-12-05 echo   hi\tthere\n')
    expect(addBotMemoryFact(added, 'echo hi there', '2026-12-05')).toBe(added)

    const [fact] = parseBotMemoryFacts(added)
    expect(fact).toBeDefined()
    if (!fact) {
      throw new Error('expected parsed fact')
    }
    const edited = editBotMemoryFact(added, fact, 'run  cmd\tnow\n  twice')
    expect(edited).toBe('- 2026-12-05 run  cmd\tnow twice\n')

    const tagged = tagBotMemoryChanges('', '- 2026-12-05 col1\t\tcol2  end\n', 'Slack, Dana')
    expect(tagged).toBe('- 2026-12-05 col1\t\tcol2  end · from: Slack, Dana\n')
  })

  it('collapses U+2028, U+2029, and CRLF to single spaces while preserving interior spacing and CRLF line endings', () => {
    const crlf = '- 2026-12-01 old\r\n'
    const added = addBotMemoryFact(crlf, 'a  b\u2028c\td\u2029e   f\r\ng', '2026-12-05')
    expect(added).toBe('- 2026-12-05 a  b c\td e   f g\r\n- 2026-12-01 old\r\n')

    const [fact] = parseBotMemoryFacts(added)
    expect(fact).toBeDefined()
    if (!fact) {
      throw new Error('expected parsed fact')
    }
    const edited = editBotMemoryFact(added, fact, 'x  y\u2028\u2029z\t\tw\r\n  end')
    expect(edited).toBe('- 2026-12-05 x  y z\t\tw end\r\n- 2026-12-01 old\r\n')
  })

  it('falls back to a collapsed-key anchor outside code fences when putting back a line', () => {
    const file = [
      '- 2026-12-05 anchor  line',
      '- 2026-12-05 tail',
      '```md',
      '- 2026-12-05 anchor  line',
      '```',
      ''
    ].join('\n')
    const restored = applyBotMemoryChange(file, {
      added: [{ line: '- 2026-12-05 put  back', after: '- 2026-12-05 anchor line' }],
      removed: []
    })
    expect(restored).toBe(
      [
        '- 2026-12-05 anchor  line',
        '- 2026-12-05 put  back',
        '- 2026-12-05 tail',
        '```md',
        '- 2026-12-05 anchor  line',
        '```',
        ''
      ].join('\n')
    )
  })
})

describe('bot memory full-width colon dates', () => {
  it('parses a date followed by a full-width colon as a dated fact', () => {
    const memory = [
      '- 2026-12-23：Sample fact about the project.',
      '- 2026-12-24：  Spaced sample fact.',
      '- 2026-12-25: ASCII colon fact.'
    ].join('\n')
    expect(parseBotMemoryFacts(memory)).toEqual([
      { line: 0, date: '2026-12-23', text: 'Sample fact about the project.', source: null },
      { line: 1, date: '2026-12-24', text: 'Spaced sample fact.', source: null },
      { line: 2, date: '2026-12-25', text: 'ASCII colon fact.', source: null }
    ])
  })
})

import { describe, expect, it } from 'vitest'
import {
  addBotMemoryFact,
  applyBotMemoryChange,
  editBotMemoryFact,
  parseBotMemoryFacts,
  tagBotMemoryChanges
} from '#shared/bot-memory-lines'
import { botMemoryFactHasWords } from '#shared/bot-memory-quick-add'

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

describe('bot memory dated facts', () => {
  it('rejects a lone hyphen in Quick Add but preserves leading hyphens in fact text', () => {
    expect(botMemoryFactHasWords('-')).toBe(false)

    const added = addBotMemoryFact('- 2026-12-27 20°C\n', '-20°C', '2026-12-28')
    const memory = addBotMemoryFact(added, '--dry-run is required', '2026-12-28')
    expect(parseBotMemoryFacts(memory)).toMatchObject([
      { date: '2026-12-28', text: '--dry-run is required' },
      { date: '2026-12-28', text: '-20°C' },
      { date: '2026-12-27', text: '20°C' }
    ])
  })

  it('keeps the minus sign when editing and rereading a dated fact', () => {
    const memory = '- 2026-12-28 -20°C · from: Slack, Dana\n'
    const [fact] = parseBotMemoryFacts(memory)
    const edited = editBotMemoryFact(memory, fact, `${fact.text} overnight`)

    expect(edited).toBe('- 2026-12-28 -20°C overnight · from: Slack, Dana\n')
    expect(parseBotMemoryFacts(edited)[0].text).toBe('-20°C overnight')
  })

  it('accepts colons and dashes as date separators', () => {
    const memory = [
      '- 2026-12-23：Sample fact about the project.',
      '- 2026-12-24：  Spaced sample fact.',
      '- 2026-12-25: ASCII colon fact.',
      '- 2026-12-26 - Spaced hyphen.',
      '- 2026-12-27- Hyphen after date.',
      '- 2026-12-28 — Em dash.',
      '- 2026-12-29 – En dash.',
      '2026-12-28-Fact'
    ].join('\n')
    expect(parseBotMemoryFacts(memory)).toEqual([
      { line: 0, date: '2026-12-23', text: 'Sample fact about the project.', source: null },
      { line: 1, date: '2026-12-24', text: 'Spaced sample fact.', source: null },
      { line: 2, date: '2026-12-25', text: 'ASCII colon fact.', source: null },
      { line: 3, date: '2026-12-26', text: 'Spaced hyphen.', source: null },
      { line: 4, date: '2026-12-27', text: 'Hyphen after date.', source: null },
      { line: 5, date: '2026-12-28', text: 'Em dash.', source: null },
      { line: 6, date: '2026-12-29', text: 'En dash.', source: null },
      { line: 7, date: '2026-12-28', text: 'Fact', source: null }
    ])
  })
})

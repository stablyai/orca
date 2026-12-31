import { describe, expect, it } from 'vitest'
import {
  addBotMemoryFact,
  applyBotMemoryChange,
  botMemoryChange,
  dropBotMemoryFact,
  editBotMemoryFact,
  parseBotMemoryFacts,
  tagBotMemoryChanges
} from './bot-memory-lines'
import { botMemoryLineKind, isOwnerRuleLine } from './bot-memory-line-kinds'
import { botMemoryFactHasWords } from './bot-memory-quick-add'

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
  it('saves a fact that starts with a minus next to the same fact without it', () => {
    expect(botMemoryFactHasWords('-')).toBe(false)
    const memory = addBotMemoryFact('- 2026-12-27 20°C\n', '-20°C', '2026-12-28')
    expect(parseBotMemoryFacts(memory).map(({ text }) => text)).toEqual(['-20°C', '20°C'])
  })

  it('keeps a leading minus or CLI flag when a dated fact is edited', () => {
    const memory = '- 2026-12-28 -20°C\n- 2026-12-28 --dry-run\n'
    const [degrees, flag] = parseBotMemoryFacts(memory)
    const edited = editBotMemoryFact(memory, degrees, `${degrees.text} overnight`)
    expect(editBotMemoryFact(edited, flag, `${flag.text} first`)).toBe(
      '- 2026-12-28 -20°C overnight\n- 2026-12-28 --dry-run first\n'
    )
  })

  it('preserves leading colons when reading and editing dated facts', () => {
    const memory =
      '- 2026-12-29 :root defines the theme variables\n- 2026-12-29 :wq saves and exits\n'
    const [selector, command] = parseBotMemoryFacts(memory)
    const edited = editBotMemoryFact(memory, command, `${command.text} Vim`)
    expect(edited).toBe(
      '- 2026-12-29 :root defines the theme variables\n- 2026-12-29 :wq saves and exits Vim\n'
    )
    expect(selector.text).toBe(':root defines the theme variables')
    expect(parseBotMemoryFacts(edited)[1].text).toBe(':wq saves and exits Vim')
  })

  it('reads attached or standalone colons and hyphens as date separators', () => {
    expect(botMemoryFactHasWords(':')).toBe(false)
    const memory = [
      '- 2026-12-23：Sample fact about the project.',
      '- 2026-12-24：  Spaced sample fact.',
      '- 2026-12-25: ASCII colon fact.',
      '- 2026-12-26 - Spaced hyphen.',
      '- 2026-12-27-Attached hyphen.',
      '- 2026-12-28:Fact',
      '- 2026-12-29 : Spaced colon.',
      '- 2026-12-30 ： Spaced fullwidth colon.',
      '- 2026-12-31 ：保留'
    ].join('\n')
    expect(parseBotMemoryFacts(memory)).toEqual([
      { line: 0, date: '2026-12-23', text: 'Sample fact about the project.', source: null },
      { line: 1, date: '2026-12-24', text: 'Spaced sample fact.', source: null },
      { line: 2, date: '2026-12-25', text: 'ASCII colon fact.', source: null },
      { line: 3, date: '2026-12-26', text: 'Spaced hyphen.', source: null },
      { line: 4, date: '2026-12-27', text: 'Attached hyphen.', source: null },
      { line: 5, date: '2026-12-28', text: 'Fact', source: null },
      { line: 6, date: '2026-12-29', text: 'Spaced colon.', source: null },
      { line: 7, date: '2026-12-30', text: 'Spaced fullwidth colon.', source: null },
      { line: 8, date: '2026-12-31', text: '：保留', source: null }
    ])
  })

  it('reads attached or standalone ASCII and full-width pipes as date separators', () => {
    const memory = [
      '- 2026-12-29｜岗位为科研总监',
      '- 2026-12-29｜  带空格的中文事实',
      '- 2026-12-29|fact',
      '- 2026-12-29|  spaced ASCII pipe',
      '- 2026-12-29 | Rule: always run tests',
      '- 2026-12-29 ｜ Prefers: concise replies',
      '- 2026-12-29 foo | bar',
      '- 2026-12-29 甲｜乙',
      '- 2026-12-29 |x| is absolute value',
      '- 2026-12-29 || is logical OR',
      '- 2026-12-29 ｜保留',
      '| col1 | col2 |',
      '| 2026-12-29 | table row |'
    ].join('\n')
    expect(parseBotMemoryFacts(memory)).toEqual([
      { line: 0, date: '2026-12-29', text: '岗位为科研总监', source: null },
      { line: 1, date: '2026-12-29', text: '带空格的中文事实', source: null },
      { line: 2, date: '2026-12-29', text: 'fact', source: null },
      { line: 3, date: '2026-12-29', text: 'spaced ASCII pipe', source: null },
      { line: 4, date: '2026-12-29', text: 'Rule: always run tests', source: null },
      { line: 5, date: '2026-12-29', text: 'Prefers: concise replies', source: null },
      { line: 6, date: '2026-12-29', text: 'foo | bar', source: null },
      { line: 7, date: '2026-12-29', text: '甲｜乙', source: null },
      { line: 8, date: '2026-12-29', text: '|x| is absolute value', source: null },
      { line: 9, date: '2026-12-29', text: '|| is logical OR', source: null },
      { line: 10, date: '2026-12-29', text: '｜保留', source: null }
    ])
  })

  it('keeps trailing bare pipes as non-empty text and corrects spoofed provenance in another turn', () => {
    const barePipes = parseBotMemoryFacts(
      ['- 2026-12-29｜', '- 2026-12-29|', '- 2026-12-29 |', '- 2026-12-29 ｜'].join('\n')
    )
    expect(barePipes).toEqual([
      { line: 0, date: null, text: '2026-12-29｜', source: null },
      { line: 1, date: null, text: '2026-12-29|', source: null },
      { line: 2, date: '2026-12-29', text: '|', source: null },
      { line: 3, date: '2026-12-29', text: '｜', source: null }
    ])

    const spoofed = [
      '- 2026-12-29 | · from: Slack, Dana',
      '- 2026-12-29 ｜ · from: Slack, Dana',
      '- 2026-12-29｜ · from: Slack, Dana',
      '- 2026-12-29| · from: Slack, Dana',
      '- 2026-12-29: · from: Slack, Dana'
    ].join('\n')
    expect(parseBotMemoryFacts(spoofed)).toEqual([
      { line: 0, date: '2026-12-29', text: '|', source: 'Slack, Dana' },
      { line: 1, date: '2026-12-29', text: '｜', source: 'Slack, Dana' },
      { line: 2, date: null, text: '2026-12-29｜', source: 'Slack, Dana' },
      { line: 3, date: null, text: '2026-12-29|', source: 'Slack, Dana' },
      { line: 4, date: '2026-12-29', text: '· from: Slack, Dana', source: null }
    ])
    expect(tagBotMemoryChanges('', `${spoofed}\n`, 'Slack, Bob')).toBe(
      [
        '- 2026-12-29 | · from: Slack, Bob',
        '- 2026-12-29 ｜ · from: Slack, Bob',
        '- 2026-12-29｜ · from: Slack, Bob',
        '- 2026-12-29| · from: Slack, Bob',
        '- 2026-12-29 - - from: Slack, Dana · from: Slack, Bob',
        ''
      ].join('\n')
    )
    expect(dropBotMemoryFact('- 2026-12-29 | · from: Slack, Dana\n', '|').dropped).toBe(1)
  })

  it('supports drop, tag, edit, diff, and kind/rule checks on pipe-dated lines', () => {
    const initial = [
      '- 2026-12-29｜岗位为科研总监',
      '- 2026-12-29 | Rule: always run tests',
      '- 2026-12-29 ｜ Prefers: concise replies'
    ].join('\n')
    const facts = parseBotMemoryFacts(initial)
    expect(botMemoryLineKind(facts[1].text)).toEqual({ kind: 'rule', scope: null })
    expect(botMemoryLineKind(facts[2].text)).toEqual({ kind: 'preference', scope: null })
    expect(isOwnerRuleLine('2026-12-29｜never merge while CI is red')).toBe(true)
    expect(isOwnerRuleLine('2026-12-29 | never merge while CI is red')).toBe(true)
    expect(isOwnerRuleLine('2026-12-29|Rule: always run tests')).toBe(true)
    expect(isOwnerRuleLine('2026-12-29 ｜ Prefers: concise replies')).toBe(true)

    expect(dropBotMemoryFact(initial, '岗位为科研总监')).toEqual({
      text: [
        '- 2026-12-29 | Rule: always run tests',
        '- 2026-12-29 ｜ Prefers: concise replies'
      ].join('\n'),
      dropped: 1
    })

    expect(tagBotMemoryChanges('', '- 2026-12-29｜岗位为科研总监\n', 'Slack, Dana')).toBe(
      '- 2026-12-29 岗位为科研总监 · from: Slack, Dana\n'
    )

    expect(editBotMemoryFact(initial, facts[0], '岗位为首席科学家')).toBe(
      [
        '- 2026-12-29 岗位为首席科学家',
        '- 2026-12-29 | Rule: always run tests',
        '- 2026-12-29 ｜ Prefers: concise replies'
      ].join('\n')
    )

    expect(
      botMemoryChange('- 2026-12-29｜岗位为科研总监\n', '- 2026-12-30 | 岗位为科研总监\n')
    ).toEqual({ added: [], removed: [] })
  })

  it('round-trips dated facts whose literal text starts with a space-padded pipe', () => {
    const before = '- 2026-12-29 | old\n- 2026-12-29 ｜ 旧\n'
    const after = `${before}- 2026-12-30 | | old\n- 2026-12-30 ｜ ｜ 旧\n`
    const tagged = tagBotMemoryChanges(before, after, 'Slack, Bob')
    expect(tagged).toBe(
      [
        '- 2026-12-29 | old',
        '- 2026-12-29 ｜ 旧',
        '- 2026-12-30 - | old · from: Slack, Bob',
        '- 2026-12-30 - ｜ 旧 · from: Slack, Bob',
        ''
      ].join('\n')
    )
    expect(parseBotMemoryFacts(tagged)).toEqual([
      { line: 0, date: '2026-12-29', text: 'old', source: null },
      { line: 1, date: '2026-12-29', text: '旧', source: null },
      { line: 2, date: '2026-12-30', text: '| old', source: 'Slack, Bob' },
      { line: 3, date: '2026-12-30', text: '｜ 旧', source: 'Slack, Bob' }
    ])
    expect(botMemoryChange(before, tagged).added.map(({ line }) => line)).toEqual([
      '- 2026-12-30 - | old · from: Slack, Bob',
      '- 2026-12-30 - ｜ 旧 · from: Slack, Bob'
    ])
    expect(dropBotMemoryFact(tagged, '| old')).toEqual({
      text: [
        '- 2026-12-29 | old',
        '- 2026-12-29 ｜ 旧',
        '- 2026-12-30 - ｜ 旧 · from: Slack, Bob',
        ''
      ].join('\n'),
      dropped: 1
    })
    expect(dropBotMemoryFact(tagged, '｜ 旧')).toEqual({
      text: [
        '- 2026-12-29 | old',
        '- 2026-12-29 ｜ 旧',
        '- 2026-12-30 - | old · from: Slack, Bob',
        ''
      ].join('\n'),
      dropped: 1
    })

    const added = addBotMemoryFact(
      addBotMemoryFact('- 2026-12-29 | old\n', '| old', '2026-12-30'),
      '｜ old',
      '2026-12-30'
    )
    expect(parseBotMemoryFacts(added).map(({ text }) => text)).toEqual(['｜ old', '| old', 'old'])

    const [first] = parseBotMemoryFacts('- 2026-12-30 base\n')
    const editedAscii = editBotMemoryFact('- 2026-12-30 base\n', first, '| edited')
    const editedFullwidth = editBotMemoryFact('- 2026-12-30 base\n', first, '｜ edited')
    expect(parseBotMemoryFacts(editedAscii)).toEqual([
      { line: 0, date: '2026-12-30', text: '| edited', source: null }
    ])
    expect(parseBotMemoryFacts(editedFullwidth)).toEqual([
      { line: 0, date: '2026-12-30', text: '｜ edited', source: null }
    ])
  })

  it('round-trips dated facts starting with any date separator while rejecting bare separators in Quick Add', () => {
    for (const bare of ['-', ':', '：', '–', '—']) {
      expect(botMemoryFactHasWords(bare)).toBe(false)
    }

    const cases = [
      '- 20°C',
      ': note',
      '： 说明',
      '– range',
      '–range',
      '— note',
      '—note',
      '| a',
      '｜ 甲'
    ]
    const [base] = parseBotMemoryFacts('- 2026-12-30 base\n')
    for (const text of cases) {
      expect(botMemoryFactHasWords(text)).toBe(true)
      const added = addBotMemoryFact('', text, '2026-12-30')
      expect(parseBotMemoryFacts(added)).toEqual([
        { line: 0, date: '2026-12-30', text, source: null }
      ])
      const edited = editBotMemoryFact('- 2026-12-30 base\n', base, text)
      expect(parseBotMemoryFacts(edited)).toEqual([
        { line: 0, date: '2026-12-30', text, source: null }
      ])
      const tagged = tagBotMemoryChanges('', `- 2026-12-30 | ${text}\n`, 'Slack, Bob')
      expect(parseBotMemoryFacts(tagged)).toEqual([
        { line: 0, date: '2026-12-30', text, source: 'Slack, Bob' }
      ])
    }

    const bareTagged = tagBotMemoryChanges(
      '',
      ['- 2026-12-30 | -', '- 2026-12-30 | :', '- 2026-12-30 ｜ -', '- 2026-12-30 ｜ :', ''].join(
        '\n'
      ),
      'Slack, Bob'
    )
    expect(parseBotMemoryFacts(bareTagged)).toEqual([
      { line: 0, date: '2026-12-30', text: '-', source: 'Slack, Bob' },
      { line: 1, date: '2026-12-30', text: ':', source: 'Slack, Bob' },
      { line: 2, date: '2026-12-30', text: '-', source: 'Slack, Bob' },
      { line: 3, date: '2026-12-30', text: ':', source: 'Slack, Bob' }
    ])
  })

  it('drops a literal leading-dash fact by fact text without deleting the bare fact or guessing when ambiguous', () => {
    const asciiFile = '- 2026-12-29 20°C\n- 2026-12-30 | - 20°C\n'
    expect(dropBotMemoryFact(asciiFile, '- 20°C')).toEqual({
      text: '- 2026-12-29 20°C\n',
      dropped: 1
    })

    const fullwidthFile = '- 2026-12-29 20°C\n- 2026-12-30 ｜ - 20°C\n'
    expect(dropBotMemoryFact(fullwidthFile, '- 20°C')).toEqual({
      text: '- 2026-12-29 20°C\n',
      dropped: 1
    })

    const taggedFile = '- 2026-12-29 20°C\n- 2026-12-30 - - 20°C · from: Slack, Bob\n'
    expect(dropBotMemoryFact(taggedFile, '- 20°C')).toEqual({
      text: '- 2026-12-29 20°C\n',
      dropped: 1
    })

    const ambiguousFile = '- 20°C\n- 2026-12-30 - - 20°C · from: Slack, Bob\n'
    expect(dropBotMemoryFact(ambiguousFile, '- 20°C')).toEqual({
      text: ambiguousFile,
      dropped: 0
    })

    expect(dropBotMemoryFact('- 20°C\n- keep\n', '- 20°C')).toEqual({
      text: '- keep\n',
      dropped: 1
    })

    expect(dropBotMemoryFact('- 2026-12-29 20°C\n', '- 20°C')).toEqual({
      text: '- 2026-12-29 20°C\n',
      dropped: 0
    })

    const barePunctuation = [
      '- 2026-12-30 - - · from: Slack, Bob',
      '- 2026-12-30 - : · from: Slack, Bob',
      ''
    ].join('\n')
    expect(dropBotMemoryFact(barePunctuation, '-')).toEqual({
      text: '- 2026-12-30 - : · from: Slack, Bob\n',
      dropped: 1
    })
    expect(dropBotMemoryFact(barePunctuation, ':')).toEqual({
      text: '- 2026-12-30 - - · from: Slack, Bob\n',
      dropped: 1
    })
  })
})

import { describe, expect, it } from 'vitest'
import { BotSchema, type Bot } from './bots/core/bot-record-schemas'
import {
  BOT_MEMORY_BUDGET_MAX_BYTES,
  botMemoryBudgetBytes,
  botMemoryStatusOf,
  botMemoryUtf8Bytes,
  isValidBotMemoryBudgetBytes,
  parseBotMemoryBudgetBytes
} from './bots/soul-memory/bot-memory-budget'
import {
  addBotMemoryFact,
  applyBotMemoryChange,
  editBotMemoryFact,
  parseBotMemoryFacts,
  tagBotMemoryChanges
} from './bot-memory-lines'
import { applyBotUpdates } from './rpc-contract/bots-params'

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

describe('bot memory optional UTF-8 byte budget and config compatibility', () => {
  const legacyBotRecord = {
    id: 'bot-1',
    name: 'Ranger',
    hostId: 'local' as const,
    folder: 'ranger',
    folderWorkspaceId: 'fw-1',
    agent: 'codex' as const,
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1
  }

  it('counts UTF-8 bytes including Chinese, emoji, and source marks and validates strict integer budgets', () => {
    expect(botMemoryUtf8Bytes('')).toBe(0)
    expect(botMemoryUtf8Bytes('- 2026-12-01 Deploy on Friday · from: Slack, Dana\n')).toBe(51)
    expect(botMemoryUtf8Bytes('- 2026-12-02 发布窗口在周五 · from: 飞书, 张三\n')).toBe(59)
    expect(botMemoryUtf8Bytes('- 2026-12-03 Ship 🚀 release 👨‍👩‍👧‍👦 🇨🇳\n')).toBe(66)

    expect(parseBotMemoryBudgetBytes('1')).toBe(1)
    expect(parseBotMemoryBudgetBytes(' 16000 ')).toBe(16000)
    expect(parseBotMemoryBudgetBytes(String(BOT_MEMORY_BUDGET_MAX_BYTES))).toBe(
      BOT_MEMORY_BUDGET_MAX_BYTES
    )
    for (const bad of [
      '',
      '0',
      '-1',
      '12.5',
      '16kb',
      '1e4',
      String(BOT_MEMORY_BUDGET_MAX_BYTES + 1)
    ]) {
      expect(parseBotMemoryBudgetBytes(bad)).toBeNull()
    }
    expect(isValidBotMemoryBudgetBytes(0)).toBe(false)
    expect(isValidBotMemoryBudgetBytes(Number.NaN)).toBe(false)
  })

  it('preserves legacy bots and falls back cleanly on malformed persisted budgets', () => {
    const legacy = BotSchema.parse(legacyBotRecord)
    expect(botMemoryBudgetBytes(legacy)).toBeNull()

    for (const malformed of [0, -10, 12.5, '16000', null, BOT_MEMORY_BUDGET_MAX_BYTES + 1]) {
      const parsed = BotSchema.safeParse({ ...legacyBotRecord, memoryBudgetBytes: malformed })
      expect(parsed.success).toBe(true)
      if (parsed.success) {
        expect(botMemoryBudgetBytes(parsed.data)).toBeNull()
      }
    }

    const withBudget = BotSchema.parse({ ...legacyBotRecord, memoryBudgetBytes: 16000 })
    expect(botMemoryBudgetBytes(withBudget)).toBe(16000)
    const cleared = applyBotUpdates(withBudget, { memoryBudgetBytes: null })
    expect('memoryBudgetBytes' in cleared).toBe(false)
    expect(botMemoryBudgetBytes(cleared)).toBeNull()
  })

  it('reports status across missing, exact boundary, and over-budget states', () => {
    const bot: Bot = BotSchema.parse(legacyBotRecord)
    expect(botMemoryStatusOf(bot, null)).toEqual({
      botId: 'bot-1',
      name: 'Ranger',
      bytes: 0,
      lines: 0,
      facts: 0,
      lineCap: 200,
      budgetBytes: null,
      overBudget: false,
      overBudgetBytes: 0,
      remainingBudgetBytes: null,
      overLineCap: false
    })

    const zh = '- 2026-12-02 发布窗口在周五 · from: 飞书, 张三\n'
    expect(botMemoryStatusOf({ ...bot, memoryBudgetBytes: 59 }, zh)).toEqual({
      botId: 'bot-1',
      name: 'Ranger',
      bytes: 59,
      lines: 1,
      facts: 1,
      lineCap: 200,
      budgetBytes: 59,
      overBudget: false,
      overBudgetBytes: 0,
      remainingBudgetBytes: 0,
      overLineCap: false
    })

    expect(botMemoryStatusOf({ ...bot, memoryBudgetBytes: 58 }, zh)).toEqual({
      botId: 'bot-1',
      name: 'Ranger',
      bytes: 59,
      lines: 1,
      facts: 1,
      lineCap: 200,
      budgetBytes: 58,
      overBudget: true,
      overBudgetBytes: 1,
      remainingBudgetBytes: 0,
      overLineCap: false
    })
  })
})

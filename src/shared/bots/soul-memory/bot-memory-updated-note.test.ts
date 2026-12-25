import { describe, expect, it } from 'vitest'
import type { CopyTranslate } from '../../i18n/english-translate'
import { botMemoryUpdatedSummary, type BotMemoryUpdatedNote } from './bot-memory-updated-note'

const zhHant: Record<string, string> = {
  'components.native-chat.memoryUpdated.title': '記憶已更新',
  'components.native-chat.memoryUpdated.summaryChanges': '{{count}} 項變更',
  'components.native-chat.memoryUpdated.summaryAdded': '已新增 {{count}} 項',
  'components.native-chat.memoryUpdated.summaryRemoved': '已移除 {{count}} 項',
  'components.native-chat.memoryUpdated.summaryNotesChanged': '{{count}} 則筆記已變更',
  'components.native-chat.memoryUpdated.summarySeparator': '、'
}

const t: CopyTranslate = (key, fallback, values) =>
  (zhHant[key] ?? fallback).replace(/\{\{(\w+)\}\}/g, (_slot, name: string) =>
    String(values?.[name])
  )

const note = (patch: Partial<BotMemoryUpdatedNote> = {}): BotMemoryUpdatedNote => ({
  botId: 'bot-1',
  added: [],
  removed: [],
  topics: [],
  otherChanges: 0,
  ...patch
})

describe('botMemoryUpdatedSummary', () => {
  it('keeps English output byte-identical by default including singular plurals', () => {
    expect(botMemoryUpdatedSummary(note())).toBe('Memory updated')
    expect(botMemoryUpdatedSummary(note({ added: ['a'], removed: ['b', 'c'] }))).toBe(
      'Memory updated · 1 added, 2 removed'
    )
    expect(botMemoryUpdatedSummary(note({ topics: ['t1'] }))).toBe(
      'Memory updated · 1 note changed'
    )
    expect(botMemoryUpdatedSummary(note({ topics: ['t1', 't2'] }))).toBe(
      'Memory updated · 2 notes changed'
    )
    expect(botMemoryUpdatedSummary(note({ otherChanges: 1 }))).toBe('Memory updated · 1 change')
    expect(botMemoryUpdatedSummary(note({ added: ['a'], removed: ['b'], topics: ['t1'] }))).toBe(
      'Memory updated · 3 changes'
    )
  })

  it('uses the supplied translator and localized separator', () => {
    expect(botMemoryUpdatedSummary(note(), t)).toBe('記憶已更新')
    expect(botMemoryUpdatedSummary(note({ added: ['a'], topics: ['t1'] }), t)).toBe(
      '記憶已更新 · 已新增 1 項、1 則筆記已變更'
    )
    expect(botMemoryUpdatedSummary(note({ otherChanges: 2 }), t)).toBe('記憶已更新 · 2 項變更')
  })
})

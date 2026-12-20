import { describe, expect, it } from 'vitest'
import type { CopyTranslate } from '../../i18n/english-translate'
import { formatToolDuration } from './native-chat-tool-identity'

const zhHant: Record<string, string> = {
  'components.native-chat.duration.seconds': '{{seconds}} 秒',
  'components.native-chat.duration.minutesSeconds': '{{minutes}} 分 {{seconds}} 秒'
}

const t: CopyTranslate = (key, fallback, values) =>
  (zhHant[key] ?? fallback).replace(/\{\{(\w+)\}\}/g, (_slot, name: string) =>
    String(values?.[name])
  )

describe('formatToolDuration', () => {
  it('keeps English unit letters at one second or more when no translator is passed', () => {
    expect(formatToolDuration(1500)).toBe('1s')
    expect(formatToolDuration(65000)).toBe('1m 5s')
  })

  it('formats runs of one second or more with the caller translator', () => {
    expect(formatToolDuration(1500, (value) => `${value}ms`, t)).toBe('1 秒')
    expect(formatToolDuration(65000, (value) => `${value}ms`, t)).toBe('1 分 5 秒')
  })

  it('still uses the millisecond formatter under one second', () => {
    expect(formatToolDuration(250, (value) => `${value} 毫秒`, t)).toBe('250 毫秒')
  })
})

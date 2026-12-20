import { describe, expect, it } from 'vitest'
import type { CopyTranslate } from '../../../i18n/english-translate'
import { formatNativeChatDuration } from './native-chat-duration'
import { describeNativeChatTurnStatus } from './native-chat-turn-status'

const zhHant: Record<string, string> = {
  'components.native-chat.duration.seconds': '{{seconds}} 秒',
  'components.native-chat.duration.minutesSeconds': '{{minutes}} 分 {{seconds}} 秒',
  'components.native-chat.duration.hoursMinutesSeconds':
    '{{hours}} 小時 {{minutes}} 分 {{seconds}} 秒'
}

const t: CopyTranslate = (key, fallback, values) =>
  (zhHant[key] ?? fallback).replace(/\{\{(\w+)\}\}/g, (_slot, name: string) =>
    String(values?.[name])
  )

describe('formatNativeChatDuration', () => {
  it('keeps English output byte-identical by default', () => {
    expect(formatNativeChatDuration(-5)).toBe('0s')
    expect(formatNativeChatDuration(Number.NaN)).toBe('0s')
    expect(formatNativeChatDuration(42.9)).toBe('42s')
    expect(formatNativeChatDuration(65)).toBe('1m 5s')
    expect(formatNativeChatDuration(3661)).toBe('1h 1m 1s')
  })

  it('uses the supplied translator for seconds, minutes, and hours', () => {
    expect(formatNativeChatDuration(12, t)).toBe('12 秒')
    expect(formatNativeChatDuration(125, t)).toBe('2 分 5 秒')
    expect(formatNativeChatDuration(3661, t)).toBe('1 小時 1 分 1 秒')
  })
})

describe('describeNativeChatTurnStatus', () => {
  it('keeps English unit letters when no translator is passed', () => {
    expect(describeNativeChatTurnStatus({ workedSeconds: null, elapsedSeconds: 65 }).duration).toBe(
      '1m 5s'
    )
  })

  it('formats the turn clock with the caller translator', () => {
    expect(describeNativeChatTurnStatus({ workedSeconds: 65, elapsedSeconds: 0, t }).duration).toBe(
      '1 分 5 秒'
    )
  })
})

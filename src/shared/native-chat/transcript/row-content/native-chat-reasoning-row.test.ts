import { describe, expect, it } from 'vitest'
import type { CopyTranslate } from '../../../i18n/english-translate'
import { nativeChatReasoningHeadline } from './native-chat-reasoning-row'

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

const finished = { state: 'completed' as const, timestamp: 0, completedAt: 65_000 }

describe('nativeChatReasoningHeadline', () => {
  it('keeps the English duration when no translator is passed', () => {
    expect(nativeChatReasoningHeadline(finished, { live: false })).toEqual({
      kind: 'thoughtFor',
      duration: '1m 5s'
    })
  })

  it('formats a finished thought with the caller translator', () => {
    expect(nativeChatReasoningHeadline(finished, { live: false, t })).toEqual({
      kind: 'thoughtFor',
      duration: '1 分 5 秒'
    })
  })
})

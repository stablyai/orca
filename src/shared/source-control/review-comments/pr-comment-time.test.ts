import { describe, expect, it } from 'vitest'
import type { CopyTranslate } from '../../i18n/english-translate'
import { formatPrCommentRelativeTime } from './pr-comment-time'

const zhHant: Record<string, string> = {
  'auto.components.rightSidebar.checksPanel.commentTime.justNow': '剛剛',
  'auto.components.rightSidebar.checksPanel.commentTime.minutesAgo': '{{count}} 分鐘前',
  'auto.components.rightSidebar.checksPanel.commentTime.hoursAgo': '{{count}} 小時前',
  'auto.components.rightSidebar.checksPanel.commentTime.daysAgo': '{{count}} 天前',
  'auto.components.rightSidebar.checksPanel.commentTime.monthsAgo': '{{count}} 個月前',
  'auto.components.rightSidebar.checksPanel.commentTime.yearsAgo': '{{count}} 年前'
}

const t: CopyTranslate = (key, fallback, values) =>
  (zhHant[key] ?? fallback).replace(/\{\{(\w+)\}\}/g, (_slot, name: string) =>
    String(values?.[name])
  )

const NOW = Date.parse('2026-12-11T12:00:00Z')
const ago = (ms: number): string => new Date(NOW - ms).toISOString()

describe('formatPrCommentRelativeTime', () => {
  it('keeps English output byte-identical by default', () => {
    expect(formatPrCommentRelativeTime('not-a-date', NOW)).toBe('')
    expect(formatPrCommentRelativeTime(ago(30_000), NOW)).toBe('just now')
    expect(formatPrCommentRelativeTime(ago(5 * 60_000), NOW)).toBe('5m ago')
    expect(formatPrCommentRelativeTime(ago(3 * 3_600_000), NOW)).toBe('3h ago')
    expect(formatPrCommentRelativeTime(ago(4 * 86_400_000), NOW)).toBe('4d ago')
    expect(formatPrCommentRelativeTime(ago(65 * 86_400_000), NOW)).toBe('2mo ago')
    expect(formatPrCommentRelativeTime(ago(400 * 86_400_000), NOW)).toBe('1y ago')
  })

  it('uses the supplied translator across all ranges', () => {
    expect(formatPrCommentRelativeTime(ago(30_000), NOW, t)).toBe('剛剛')
    expect(formatPrCommentRelativeTime(ago(5 * 60_000), NOW, t)).toBe('5 分鐘前')
    expect(formatPrCommentRelativeTime(ago(3 * 3_600_000), NOW, t)).toBe('3 小時前')
    expect(formatPrCommentRelativeTime(ago(4 * 86_400_000), NOW, t)).toBe('4 天前')
    expect(formatPrCommentRelativeTime(ago(65 * 86_400_000), NOW, t)).toBe('2 個月前')
    expect(formatPrCommentRelativeTime(ago(400 * 86_400_000), NOW, t)).toBe('1 年前')
  })
})

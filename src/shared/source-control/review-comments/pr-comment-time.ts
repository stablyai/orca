import { englishTranslate, type CopyTranslate } from '../../i18n/english-translate'

export function formatPrCommentRelativeTime(
  iso: string,
  nowMs: number,
  t: CopyTranslate = englishTranslate
): string {
  const ts = Date.parse(iso)
  if (Number.isNaN(ts)) {
    return ''
  }
  const delta = nowMs - ts
  if (delta < 60_000) {
    return t('auto.components.rightSidebar.checksPanel.commentTime.justNow', 'just now')
  }
  const minutes = Math.floor(delta / 60_000)
  if (minutes < 60) {
    return t('auto.components.rightSidebar.checksPanel.commentTime.minutesAgo', '{{count}}m ago', {
      count: minutes
    })
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    return t('auto.components.rightSidebar.checksPanel.commentTime.hoursAgo', '{{count}}h ago', {
      count: hours
    })
  }
  const days = Math.floor(hours / 24)
  if (days < 30) {
    return t('auto.components.rightSidebar.checksPanel.commentTime.daysAgo', '{{count}}d ago', {
      count: days
    })
  }
  const months = Math.floor(days / 30)
  if (months < 12) {
    return t('auto.components.rightSidebar.checksPanel.commentTime.monthsAgo', '{{count}}mo ago', {
      count: months,
      defaultValue_one: '{{count}}mo ago'
    })
  }
  return t('auto.components.rightSidebar.checksPanel.commentTime.yearsAgo', '{{count}}y ago', {
    count: Math.floor(months / 12)
  })
}

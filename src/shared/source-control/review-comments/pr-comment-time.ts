type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

export function formatPrCommentRelativeTime(iso: string, nowMs: number, t?: Translate): string {
  const ts = Date.parse(iso)
  if (Number.isNaN(ts)) {
    return ''
  }
  const delta = nowMs - ts
  if (delta < 60_000) {
    return t
      ? t('auto.components.rightSidebar.checksPanel.commentTime.justNow', 'just now')
      : 'just now'
  }
  const minutes = Math.floor(delta / 60_000)
  if (minutes < 60) {
    return t
      ? t('auto.components.rightSidebar.checksPanel.commentTime.minutesAgo', '{{count}}m ago', {
          count: minutes
        })
      : `${minutes}m ago`
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    return t
      ? t('auto.components.rightSidebar.checksPanel.commentTime.hoursAgo', '{{count}}h ago', {
          count: hours
        })
      : `${hours}h ago`
  }
  const days = Math.floor(hours / 24)
  if (days < 30) {
    return t
      ? t('auto.components.rightSidebar.checksPanel.commentTime.daysAgo', '{{count}}d ago', {
          count: days
        })
      : `${days}d ago`
  }
  const months = Math.floor(days / 30)
  if (months < 12) {
    return t
      ? t('auto.components.rightSidebar.checksPanel.commentTime.monthsAgo', '{{count}}mo ago', {
          count: months
        })
      : `${months}mo ago`
  }
  const years = Math.floor(months / 12)
  return t
    ? t('auto.components.rightSidebar.checksPanel.commentTime.yearsAgo', '{{count}}y ago', {
        count: years
      })
    : `${years}y ago`
}

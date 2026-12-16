type AgeUnit = 'second' | 'minute' | 'hour' | 'day'

const shortUnit = { minute: 'm', hour: 'h', day: 'd' } as const

function formatEnglishAge(value: number, unit: AgeUnit): string {
  return unit === 'second' ? 'now' : `${value}${shortUnit[unit]}`
}

/** Compact "now / 5m / 3h / 2d" age label shared by agent rows and activity threads. */
export function formatShortTimeAgo(
  ts: number,
  now = Date.now(),
  format: (value: number, unit: AgeUnit) => string = formatEnglishAge
): string {
  const delta = now - ts
  if (delta < 60_000) {
    return format(0, 'second')
  }
  const minutes = Math.floor(delta / 60_000)
  if (minutes < 60) {
    return format(minutes, 'minute')
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    return format(hours, 'hour')
  }
  return format(Math.floor(hours / 24), 'day')
}

const timeFormat: Intl.DateTimeFormatOptions = {
  hour: 'numeric',
  minute: '2-digit'
}

function createNativeChatMessageTimeFormatter(locale: string | undefined, timeZone: string) {
  const time = new Intl.DateTimeFormat(locale, { ...timeFormat, timeZone })
  const dateOptions: Intl.DateTimeFormatOptions = {
    ...timeFormat,
    timeZone,
    month: 'short',
    day: 'numeric'
  }
  const dateTime = new Intl.DateTimeFormat(locale, dateOptions)
  const dateTimeWithYear = new Intl.DateTimeFormat(locale, { ...dateOptions, year: 'numeric' })
  const full = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeStyle: 'long', timeZone })
  const day = new Intl.DateTimeFormat(locale, { timeZone, month: 'short', day: 'numeric' })
  const weekday = new Intl.DateTimeFormat(locale, { timeZone, weekday: 'short' })
  const dayWithYear = new Intl.DateTimeFormat(locale, {
    timeZone,
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  })
  const compact = (date: Date, now = new Date()): string => {
    if (date.toDateString() === now.toDateString()) {
      return time.format(date)
    }
    return date.getFullYear() === now.getFullYear() ? day.format(date) : dayWithYear.format(date)
  }

  return {
    /** `yesterday` wraps the time in the UI language's "Yesterday {{time}}"; without it, yesterday shows its date. */
    format(date: Date, now = new Date(), yesterday?: (time: string) => string): string {
      if (date.toDateString() === now.toDateString()) {
        return time.format(date)
      }
      if (yesterday) {
        const dayBefore = new Date(now)
        dayBefore.setDate(now.getDate() - 1)
        if (date.toDateString() === dayBefore.toDateString()) {
          return yesterday(time.format(date))
        }
      }
      return date.getFullYear() === now.getFullYear()
        ? dateTime.format(date)
        : dateTimeWithYear.format(date)
    },
    /** For a narrow column: today's time, else only the day. */
    formatCompact: compact,
    /** Shortest: today's time, the weekday within the last six days, else the day. */
    formatDay(date: Date, now = new Date()): string {
      const sixDaysAgo = new Date(now)
      sixDaysAgo.setHours(0, 0, 0, 0)
      sixDaysAgo.setDate(sixDaysAgo.getDate() - 6)
      if (date.toDateString() !== now.toDateString() && date >= sixDaysAgo && date <= now) {
        return weekday.format(date)
      }
      return compact(date, now)
    },
    formatFull(date: Date): string {
      return full.format(date)
    }
  }
}

type NativeChatMessageDay = { date: Date; timeZone: string }

let daySnapshot: NativeChatMessageDay | null = null
let checkedAt: number | null = null

export function getNativeChatMessageDay(now: number): NativeChatMessageDay {
  if (daySnapshot && checkedAt === now) {
    return daySnapshot
  }
  const date = new Date(now)
  const timeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone
  checkedAt = now
  if (
    !daySnapshot ||
    daySnapshot.date.toDateString() !== date.toDateString() ||
    daySnapshot.timeZone !== timeZone
  ) {
    daySnapshot = { date, timeZone }
  }
  return daySnapshot
}

let cached: {
  locale: string | undefined
  timeZone: string
  formatter: ReturnType<typeof createNativeChatMessageTimeFormatter>
} | null = null

export function getNativeChatMessageTimeFormatter(
  locale?: string,
  { timeZone } = getNativeChatMessageDay(Date.now())
) {
  if (!cached || cached.locale !== locale || cached.timeZone !== timeZone) {
    cached = {
      locale,
      timeZone,
      formatter: createNativeChatMessageTimeFormatter(locale, timeZone)
    }
  }
  return cached.formatter
}

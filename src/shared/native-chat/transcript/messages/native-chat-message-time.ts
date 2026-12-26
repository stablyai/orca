const timeFormat: Intl.DateTimeFormatOptions = {
  hour: 'numeric',
  minute: '2-digit'
}

const timeOfDayFormat: Intl.DateTimeFormatOptions = {
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit'
}

function isDayBefore(date: Date, now: Date): boolean {
  const dayBefore = new Date(now)
  dayBefore.setDate(now.getDate() - 1)
  return date.toDateString() === dayBefore.toDateString()
}

function createNativeChatMessageTimeFormatter(
  locale: string | undefined,
  timeZone: string | undefined
) {
  let tzOption: Pick<Intl.DateTimeFormatOptions, 'timeZone'> = timeZone ? { timeZone } : {}
  let time: Intl.DateTimeFormat
  let timeOfDay: Intl.DateTimeFormat
  try {
    time = new Intl.DateTimeFormat(locale, { ...timeFormat, ...tzOption })
    timeOfDay = new Intl.DateTimeFormat(locale, { ...timeOfDayFormat, ...tzOption })
  } catch (error) {
    // Broken/missing OS tzdata (e.g. Linux /etc/localtime) can yield 'Etc/Unknown' from resolvedOptions().
    if (!(error instanceof RangeError) || !tzOption.timeZone) {
      throw error
    }
    tzOption = {}
    time = new Intl.DateTimeFormat(locale, timeFormat)
    timeOfDay = new Intl.DateTimeFormat(locale, timeOfDayFormat)
  }
  const dateOptions: Intl.DateTimeFormatOptions = {
    ...timeFormat,
    ...tzOption,
    month: 'short',
    day: 'numeric'
  }
  const dateTime = new Intl.DateTimeFormat(locale, dateOptions)
  const dateTimeWithYear = new Intl.DateTimeFormat(locale, { ...dateOptions, year: 'numeric' })
  const full = new Intl.DateTimeFormat(locale, {
    dateStyle: 'full',
    timeStyle: 'long',
    ...tzOption
  })
  const day = new Intl.DateTimeFormat(locale, { ...tzOption, month: 'short', day: 'numeric' })
  const dayWithYear = new Intl.DateTimeFormat(locale, {
    ...tzOption,
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  })
  /** Always names the day: "Dec 15, 2:15 PM". */
  const formatDated = (date: Date, now = new Date()): string =>
    date.getFullYear() === now.getFullYear() ? dateTime.format(date) : dateTimeWithYear.format(date)

  return {
    /** `yesterday` wraps the time in the UI language's "Yesterday {{time}}"; without it, yesterday shows its date. */
    format(date: Date, now = new Date(), yesterday?: (time: string) => string): string {
      if (date.toDateString() === now.toDateString()) {
        return time.format(date)
      }
      if (yesterday && isDayBefore(date, now)) {
        return yesterday(time.format(date))
      }
      return formatDated(date, now)
    },
    formatDated,
    /** Locale wall-clock time with seconds (`14:32:05` or `2:32:05 PM`), independent of day. */
    formatTimeOfDay(date: Date): string {
      return timeOfDay.format(date)
    },
    /** For a narrow column: today's time, else only the day, with `yesterday` as its word. */
    formatCompact(date: Date, now = new Date(), yesterday?: string): string {
      if (date.toDateString() === now.toDateString()) {
        return time.format(date)
      }
      if (yesterday && isDayBefore(date, now)) {
        return yesterday
      }
      return date.getFullYear() === now.getFullYear() ? day.format(date) : dayWithYear.format(date)
    },
    /** "10:30 – 11:08 AM", with `today` or `yesterday` wrapping it, else with its dates. */
    formatRange(
      from: Date,
      to: Date,
      now: Date,
      today: (time: string) => string,
      yesterday: (time: string) => string
    ): string {
      const sameDay = from.toDateString() === to.toDateString()
      const range = (format: Intl.DateTimeFormat): string =>
        to.getTime() - from.getTime() < 60_000 ? format.format(from) : format.formatRange(from, to)
      if (sameDay && from.toDateString() === now.toDateString()) {
        return today(range(time))
      }
      if (sameDay && isDayBefore(from, now)) {
        return yesterday(range(time))
      }
      return range(from.getFullYear() === now.getFullYear() ? dateTime : dateTimeWithYear)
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
  timeZone: string | undefined
  formatter: ReturnType<typeof createNativeChatMessageTimeFormatter>
} | null = null

export function getNativeChatMessageTimeFormatter(
  locale?: string,
  { timeZone }: Partial<NativeChatMessageDay> = getNativeChatMessageDay(Date.now())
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

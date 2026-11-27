import { localeHourCycle } from '../i18n/time-format-preference'
import { formatShortTimeAgo } from '../time-format/short-time-ago'

/** When a worker's progress note was written, in epoch ms; null when an older host sent no time.
 *  Every surface labels a note with this, so an old note never reads as current activity. */
export function progressNoteTime(updatedAt: number | string | null | undefined): number | null {
  const at = typeof updatedAt === 'string' ? Date.parse(updatedAt) : updatedAt
  return at === null || at === undefined || !Number.isFinite(at) ? null : at
}

/** The note's clock time, with its date unless it was written on `today`'s calendar day; always
 *  with its date when no `today` is given (a rendered row has no clock to know the day). */
export function progressNoteClock(at: number, today: number | null, locale?: string): string {
  const date = new Date(at)
  const pinned = localeHourCycle(locale)
  const time = date.toLocaleTimeString(locale, {
    hour: pinned === 'h12' ? 'numeric' : '2-digit',
    minute: '2-digit',
    ...(pinned ? { hourCycle: pinned === 'h12' ? 'h12' : 'h23' } : { hour12: false })
  })
  return today !== null && date.toDateString() === new Date(today).toDateString()
    ? time
    : `${date.toLocaleDateString(locale, { month: 'short', day: 'numeric' })} ${time}`
}

/** A note's age in English for the CLI, computed at print time: `note from 08:13, 11h ago`. */
export function progressNoteAgeText(
  updatedAt: number | string | null | undefined,
  now: number
): string {
  const at = progressNoteTime(updatedAt)
  if (at === null) {
    return 'earlier note'
  }
  const ago = formatShortTimeAgo(at, now)
  return `note from ${progressNoteClock(at, now)}, ${ago === 'now' ? 'just now' : `${ago} ago`}`
}

/** The note as the CLI prints it, e.g. `running checks (note from 08:13, 11h ago)`. */
export function progressNoteText(params: {
  note: string
  updatedAt: number | string | null | undefined
  now: number
}): string {
  return `${params.note} (${progressNoteAgeText(params.updatedAt, params.now)})`
}

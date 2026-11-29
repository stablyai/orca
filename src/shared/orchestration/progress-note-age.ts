import { formatShortTimeAgo } from '../time-format/short-time-ago'

/** A `task-update --note` older than this reads as a past note, even mid-turn. */
export const PROGRESS_NOTE_FRESH_MS = 15 * 60_000

const DAY_MS = 24 * 60 * 60_000

export type ProgressNoteAgeParams = {
  /** Epoch ms or an ISO timestamp; absent from older hosts. */
  updatedAt: number | string | null | undefined
  /** The worker's agent is mid-turn now. */
  midTurn: boolean
  /** When the running turn started, when the surface knows it. */
  turnStartedAt?: number | null
  now: number
}

/** When a note must carry its age so it never reads as live: its epoch ms, `unknown` when an older
 *  host sent no time (even mid-turn: its age can't be proved), or null while its agent is mid-turn
 *  and wrote it in this turn, recently. */
export function progressNoteAge(params: ProgressNoteAgeParams): number | 'unknown' | null {
  const at = typeof params.updatedAt === 'string' ? Date.parse(params.updatedAt) : params.updatedAt
  if (at === null || at === undefined || !Number.isFinite(at)) {
    return 'unknown'
  }
  const current =
    params.midTurn &&
    params.now - at < PROGRESS_NOTE_FRESH_MS &&
    (params.turnStartedAt === null ||
      params.turnStartedAt === undefined ||
      at >= params.turnStartedAt)
  return current ? null : at
}

/** The note's clock time, with its date once it is a day old. */
export function progressNoteClock(at: number, now: number, locale?: string): string {
  const date = new Date(at)
  const time = date.toLocaleTimeString(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  })
  return now - at < DAY_MS
    ? time
    : `${date.toLocaleDateString(locale, { month: 'short', day: 'numeric' })} ${time}`
}

/** A note's age in English, e.g. `note from 08:13, 11h ago`; null while it reads as current. */
export function progressNoteAgeText(params: ProgressNoteAgeParams): string | null {
  const at = progressNoteAge(params)
  if (at === null) {
    return null
  }
  if (at === 'unknown') {
    return 'earlier note'
  }
  const ago = formatShortTimeAgo(at, params.now)
  return `note from ${progressNoteClock(at, params.now)}, ${ago === 'now' ? 'just now' : `${ago} ago`}`
}

/** The note as the CLI prints it, e.g. `running checks (note from 08:13, 11h ago)`. */
export function progressNoteText(params: ProgressNoteAgeParams & { note: string }): string {
  const age = progressNoteAgeText(params)
  return age ? `${params.note} (${age})` : params.note
}

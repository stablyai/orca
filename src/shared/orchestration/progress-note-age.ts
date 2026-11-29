import { formatShortTimeAgo } from '../time-format/short-time-ago'

/** A `task-update --note` older than this reads as a past note, even mid-turn. */
export const PROGRESS_NOTE_FRESH_MS = 15 * 60_000

/** A worker's progress note as every surface prints it: plain only when written during the turn
 *  running now and recently; otherwise labeled with when it was written, so it never reads as live. */
export function progressNoteText(params: {
  note: string
  /** Epoch ms or an ISO timestamp; absent from older hosts. */
  updatedAt: number | string | null | undefined
  /** The worker's agent is mid-turn now. */
  midTurn: boolean
  /** When the running turn started, when the surface knows it. */
  turnStartedAt?: number | null
  now: number
}): string {
  const at = typeof params.updatedAt === 'string' ? Date.parse(params.updatedAt) : params.updatedAt
  if (at === null || at === undefined || !Number.isFinite(at)) {
    return params.midTurn ? params.note : `${params.note} (earlier note)`
  }
  const current =
    params.midTurn &&
    params.now - at < PROGRESS_NOTE_FRESH_MS &&
    (params.turnStartedAt === null ||
      params.turnStartedAt === undefined ||
      at >= params.turnStartedAt)
  if (current) {
    return params.note
  }
  const ago = formatShortTimeAgo(at, params.now)
  return `${params.note} (note from ${noteClock(at, params.now)}, ${ago === 'now' ? 'just now' : `${ago} ago`})`
}

function noteClock(at: number, now: number): string {
  const date = new Date(at)
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
  return now - at < 24 * 60 * 60_000
    ? time
    : `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`
}

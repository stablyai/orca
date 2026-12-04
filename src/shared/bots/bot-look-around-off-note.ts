// The Home Chat line left when failed looks turn Look around off; older clients paint its `text`.
import type {
  AgentJournalItemBody,
  AgentJournalPlainStatusItem
} from '../agent-session/journal/agent-session-journal-types'

export const LOOK_AROUND_OFF_NOTE_PRESENTATION = 'look-around-off'

export type LookAroundOffNote = { botId: string; count: number }

export const LOOK_AROUND_OFF_NOTE_COPY = {
  turnedOffOne:
    'Look around turned off: the last {{count}} look failed. Turn it back on in Settings.',
  turnedOffOther:
    'Look around turned off: the last {{count}} looks failed. Turn it back on in Settings.'
} as const

export function lookAroundOffNoteText(note: LookAroundOffNote): string {
  const copy =
    note.count === 1
      ? LOOK_AROUND_OFF_NOTE_COPY.turnedOffOne
      : LOOK_AROUND_OFF_NOTE_COPY.turnedOffOther
  return copy.replace('{{count}}', String(note.count))
}

export function lookAroundOffNoteBody(
  note: LookAroundOffNote
): AgentJournalPlainStatusItem & { lookAroundOff: LookAroundOffNote } {
  return {
    kind: 'status',
    text: lookAroundOffNoteText(note),
    presentation: LOOK_AROUND_OFF_NOTE_PRESENTATION,
    lookAroundOff: note
  }
}

/** The note on a journal item, or null when it carries none. */
export function lookAroundOffNoteOf(body: AgentJournalItemBody): LookAroundOffNote | null {
  return 'lookAroundOff' in body ? readLookAroundOffNote(body.lookAroundOff) : null
}

export function readLookAroundOffNote(value: unknown): LookAroundOffNote | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const note: Record<string, unknown> = { ...value }
  return typeof note.botId === 'string' &&
    typeof note.count === 'number' &&
    Number.isInteger(note.count) &&
    note.count > 0
    ? { botId: note.botId, count: note.count }
    : null
}

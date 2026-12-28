// The Home Chat lines left when failed looks or tidy-ups turn themselves off; older clients paint their `text`.
import type {
  AgentJournalItemBody,
  AgentJournalPlainStatusItem
} from '../../agent-session/journal/agent-session-journal-types'
import { readBotFailure, type BotFailure } from '../core/bot-failure-copy'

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

/** Failed tidy-ups turned Tidy-up off; its own key, so clients that know only `lookAroundOff` paint `text`. */
export type TidyUpOffNote = LookAroundOffNote & { error: string; failure?: BotFailure }

export const TIDY_UP_OFF_NOTE_COPY = {
  turnedOffOne: 'Tidy-up turned off: the last {{count}} tidy-up failed. {{error}}',
  turnedOffOther: 'Tidy-up turned off: the last {{count}} tidy-ups failed. {{error}}'
} as const

export function tidyUpOffNoteBody(
  note: TidyUpOffNote
): AgentJournalPlainStatusItem & { tidyUpOff: TidyUpOffNote } {
  const copy =
    note.count === 1 ? TIDY_UP_OFF_NOTE_COPY.turnedOffOne : TIDY_UP_OFF_NOTE_COPY.turnedOffOther
  return {
    kind: 'status',
    text: copy.replace('{{count}}', String(note.count)).replace('{{error}}', () => note.error),
    presentation: LOOK_AROUND_OFF_NOTE_PRESENTATION,
    tidyUpOff: note
  }
}

/** The note on a journal item, or null when it carries none. */
export function tidyUpOffNoteOf(body: AgentJournalItemBody): TidyUpOffNote | null {
  return 'tidyUpOff' in body ? readTidyUpOffNote(body.tidyUpOff) : null
}

function readTidyUpOffNote(value: unknown): TidyUpOffNote | null {
  const note = readLookAroundOffNote(value)
  if (!note || typeof value !== 'object' || value === null) {
    return null
  }
  const fields: Record<string, unknown> = { ...value }
  if (typeof fields.error !== 'string') {
    return null
  }
  const failure = readBotFailure(fields.failure)
  return { ...note, error: fields.error, ...(failure ? { failure } : {}) }
}

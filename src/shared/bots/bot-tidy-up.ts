// Tidy-up: a bot tidies its own memory overnight. The setting lives on the bot; absent means on,
// each night. A run's summary and the Home Chat line it leaves are read by desktop and phone alike.
import * as z from 'zod'
import { automationScheduleCalendar } from '../automations/scheduling/automation-schedule-calendar'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type {
  AgentJournalItemBody,
  AgentJournalPlainStatusItem
} from '../agent-session/journal/agent-session-journal-types'

export const TIDY_UP_EVERY_CHOICES = ['night', 'week'] as const
export type TidyUpEvery = (typeof TIDY_UP_EVERY_CHOICES)[number]

export const TIDY_UP_EVERY_LABELS: Record<TidyUpEvery, string> = {
  night: 'Each night after 3 AM',
  week: 'Once a week, after 3 AM'
}

/** Local hours a default tidy-up starts in while the host is awake; a host asleep through them
 *  catches up once it is awake, until the next scheduled start. */
export const TIDY_UP_HOURS = { from: 3, until: 8 } as const
export const TIDY_UP_WINDOW_MS = (TIDY_UP_HOURS.until - TIDY_UP_HOURS.from) * 60 * 60 * 1000
export const TIDY_UP_DEFAULT_AT = '03:00' as const
export const TIDY_UP_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/

export const TidyUpTimeSchema = lazyZodSchema(() => z.string().regex(TIDY_UP_TIME_PATTERN))

/** Half-hour time choices ("00:00" .. "23:30") for Settings and the phone. */
export const TIDY_UP_HALF_HOURS: readonly string[] = Array.from({ length: 48 }, (_, slot) => {
  const hour = Math.floor(slot / 2)
  const minute = (slot % 2) * 30
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
})

export function parseTidyUpTime(at: string | undefined): { hour: number; minute: number } {
  if (!at || !TIDY_UP_TIME_PATTERN.test(at)) {
    return { hour: TIDY_UP_HOURS.from, minute: 0 }
  }
  return { hour: Number(at.slice(0, 2)), minute: Number(at.slice(3, 5)) }
}

/** A time of day, on the clock of the bot's time zone or, without one, of its host. */
export type TidyUpStart = Pick<BotTidyUp, 'at' | 'timezone'>

/** The latest scheduled start at or before `now`. */
export function tidyUpSlot(now: number, { at, timezone }: TidyUpStart): number {
  const { hour, minute } = parseTidyUpTime(at)
  const calendar = automationScheduleCalendar(timezone)
  const today = calendar.atTime(now, hour, minute)
  return today <= now ? today : calendar.atTime(calendar.addDays(now, -1), hour, minute)
}

/** Half-hour choices including `current` in order, so a non-half-hour saved time stays selectable. */
export function tidyUpTimeChoices(current: string): string[] {
  if (!TIDY_UP_TIME_PATTERN.test(current) || TIDY_UP_HALF_HOURS.includes(current)) {
    return [...TIDY_UP_HALF_HOURS]
  }
  return [...TIDY_UP_HALF_HOURS, current].sort()
}

const TIDY_UP_CLOCK_FORMAT: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }

export function formatTidyUpTime(
  at: string | undefined,
  format: (date: Date, options: Intl.DateTimeFormatOptions) => string
): string {
  const { hour, minute } = parseTidyUpTime(at)
  return format(new Date(2000, 0, 1, hour, minute), TIDY_UP_CLOCK_FORMAT)
}

export const BotTidyUpSchema = lazyZodSchema(() =>
  z.object({
    on: z.boolean(),
    // A choice a newer client saved reads as the default rather than voiding the bot.
    every: z.enum(TIDY_UP_EVERY_CHOICES).catch('night').optional(),
    // Local start time ("HH:MM"); absent or malformed reads as 3:00 AM.
    at: z.string().regex(TIDY_UP_TIME_PATTERN).catch(TIDY_UP_DEFAULT_AT).optional(),
    /** When it was last turned on; absent, it has been on since the bot was made. */
    since: z.number().optional(),
    /** When `at` or the bot's time zone last changed; the slot already open then waits for the next one. */
    atSince: z.number().optional()
  })
)

export type BotTidyUp = {
  on: boolean
  every: TidyUpEvery
  at: string
  since?: number
  atSince?: number
  /** The bot's time zone, which `at` is read in; absent, its host's clock. */
  timezone?: string
}

export function botTidyUp(bot: {
  tidyUp?: z.infer<typeof BotTidyUpSchema>
  timezone?: string
}): BotTidyUp {
  const since = bot.tidyUp?.since
  const at = bot.tidyUp?.at
  const atSince = bot.tidyUp?.atSince
  return {
    on: bot.tidyUp?.on ?? true,
    every: bot.tidyUp?.every ?? 'night',
    at: at && TIDY_UP_TIME_PATTERN.test(at) ? at : TIDY_UP_DEFAULT_AT,
    ...(since !== undefined ? { since } : {}),
    ...(atSince !== undefined ? { atSince } : {}),
    ...(bot.timezone !== undefined ? { timezone: bot.timezone } : {})
  }
}

/** The setting after an edit: turning it on stamps when, so only nights from then on catch up. */
export function patchTidyUp(
  current: BotTidyUp,
  patch: Partial<Pick<BotTidyUp, 'on' | 'every' | 'at'>>,
  now: number
): BotTidyUp {
  const on = patch.on ?? current.on
  const since = on && !current.on ? now : current.since
  const at = patch.at ?? current.at
  const atSince = patch.at !== undefined && patch.at !== current.at ? now : current.atSince
  return {
    on,
    every: patch.every ?? current.every,
    at,
    ...(since !== undefined ? { since } : {}),
    ...(atSince !== undefined ? { atSince } : {})
  }
}

/** What one tidy-up changed, as its summary lists it. */
export const BotTidyUpSummarySchema = lazyZodSchema(() =>
  z.object({
    at: z.number(),
    tookMs: z.number(),
    chats: z.number(),
    /** Its one History row, which Undo reverts; null when only memory/ files changed. */
    rowId: z.string().nullable(),
    /** Facts it added from the owner's chats. */
    learned: z.array(z.string()),
    /** Facts a newer line replaced, moved to the archive marked so. */
    replaced: z.array(z.string()),
    filed: z.array(z.object({ topic: z.string(), count: z.number() })),
    /** Old lines moved to the archive. */
    moved: z.number(),
    /** Repeats merged into one line. */
    merged: z.number(),
    /** Why each op a tidy-up on operations asked for was skipped; absent on other tidy-ups. */
    skipped: z.array(z.string()).optional()
  })
)

export type BotTidyUpSummary = z.infer<typeof BotTidyUpSummarySchema>

export function tidyUpChangeCount(summary: BotTidyUpSummary): number {
  return (
    summary.learned.length +
    summary.replaced.length +
    summary.filed.reduce((sum, { count }) => sum + count, 0) +
    summary.moved +
    summary.merged
  )
}

/** A bot's Tidy-up as Settings and the phone show it. */
export const BotTidyUpViewSchema = lazyZodSchema(() =>
  z.object({
    setting: z.object({
      on: z.boolean(),
      every: z.enum(TIDY_UP_EVERY_CHOICES),
      // Optional so a newer client still reads an older host's view.
      at: z.string().regex(TIDY_UP_TIME_PATTERN).optional()
    }),
    /** The last tidy-up that changed something. */
    last: BotTidyUpSummarySchema.extend({ undone: z.boolean() }).nullable(),
    running: z.boolean(),
    /** Why it turned itself off, when it did after failing too often; null otherwise. */
    turnedOff: z.string().nullable(),
    /** `turnedOff` by code; read with `readBotFailure`. */
    turnedOffFailure: z.unknown().optional(),
    /** The last run's failure, when it failed. */
    error: z.string().nullable(),
    /** `error` by code, for clients to translate; read with `readBotFailure`. */
    failure: z.unknown().optional()
  })
)

export type BotTidyUpView = z.infer<typeof BotTidyUpViewSchema>

export type TidyNowRefusal = 'not_found' | 'unsupported' | 'paused' | 'running' | 'busy'

// The Home Chat line a tidy-up that changed something leaves; older clients paint its `text`.
export const TIDY_UP_NOTE_PRESENTATION = 'tidy-up'

export type BotTidyUpNote = { botId: string; changes: number }

export const TIDY_UP_NOTE_COPY = {
  tidied: 'Tidied memory · {{count}} changes'
} as const

export function tidyUpNoteText(note: BotTidyUpNote): string {
  return TIDY_UP_NOTE_COPY.tidied.replace('{{count}}', String(note.changes))
}

export function tidyUpNoteBody(
  note: BotTidyUpNote
): AgentJournalPlainStatusItem & { tidyUp: BotTidyUpNote } {
  return {
    kind: 'status',
    text: tidyUpNoteText(note),
    presentation: TIDY_UP_NOTE_PRESENTATION,
    tidyUp: note
  }
}

/** The note on a journal item, or null when it carries none. */
export function tidyUpNoteOf(body: AgentJournalItemBody): BotTidyUpNote | null {
  return 'tidyUp' in body ? readTidyUpNote(body.tidyUp) : null
}

export function readTidyUpNote(value: unknown): BotTidyUpNote | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const note: Record<string, unknown> = { ...value }
  return typeof note.botId === 'string' && typeof note.changes === 'number'
    ? { botId: note.botId, changes: note.changes }
    : null
}

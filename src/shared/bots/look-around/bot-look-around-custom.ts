// Look around's own interval and hours: what they are, when they can't run, and the looks they make.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isKnownTimeZone } from '../../automations/scheduling/automation-schedule-calendar'
import { TIDY_UP_TIME_PATTERN, parseTidyUpTime } from '../soul-memory/bot-tidy-up'

export const LOOK_AROUND_MIN_INTERVAL_MINUTES = 30
export const LOOK_AROUND_MAX_INTERVAL_MINUTES = 12 * 60
/** The intervals Settings offers; the CLI takes any whole number of minutes in range. */
export const LOOK_AROUND_INTERVAL_CHOICES = [30, 60, 120, 180, 240, 360, 720] as const

/** Looks fall at `from`, then every `intervalMinutes`, the last no later than `to`; each bot starts
 *  a little after those times (see the schedule's spread). A window ends
 *  by midnight (`to` after `from`) and never runs across it. */
export type LookAroundCustom = {
  /** Whether these hours run, rather than the preset in `every`; kept while a preset is picked. */
  on: boolean
  intervalMinutes: number
  /** "HH:MM" on the setting's clock. */
  from: string
  to: string
}

export const LOOK_AROUND_CUSTOM_DEFAULTS: LookAroundCustom = {
  on: true,
  intervalMinutes: 60,
  from: '09:00',
  to: '18:00'
}

function minuteOfDay(time: string): number {
  const { hour, minute } = parseTidyUpTime(time)
  return hour * 60 + minute
}

/** Why a custom schedule can't run, in the words the CLI and Settings show; null when it can. */
export function lookAroundCustomProblem(custom: Omit<LookAroundCustom, 'on'>): string | null {
  if (!TIDY_UP_TIME_PATTERN.test(custom.from) || !TIDY_UP_TIME_PATTERN.test(custom.to)) {
    return 'Use 24-hour times like 09:00 for the start and end.'
  }
  if (
    !Number.isInteger(custom.intervalMinutes) ||
    custom.intervalMinutes < LOOK_AROUND_MIN_INTERVAL_MINUTES ||
    custom.intervalMinutes > LOOK_AROUND_MAX_INTERVAL_MINUTES
  ) {
    return `The interval must be a whole number of minutes from ${LOOK_AROUND_MIN_INTERVAL_MINUTES} to ${LOOK_AROUND_MAX_INTERVAL_MINUTES}.`
  }
  if (minuteOfDay(custom.to) <= minuteOfDay(custom.from)) {
    return 'The end time must be after the start time on the same day; a window can’t run past midnight.'
  }
  return null
}

/** An IANA zone name such as Asia/Shanghai that this runtime knows. */
export const LookAroundTimeZoneSchema = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(100)
    .refine(isKnownTimeZone, 'Unknown time zone; use an IANA name like Asia/Shanghai.')
)

/** Only the parts an edit names; the host lays them over what is saved and checks the result
 *  (see `lookAroundCustomMerged`). */
export const LookAroundCustomPatchSchema = lazyZodSchema(() =>
  z.object({
    on: z.boolean().optional(),
    intervalMinutes: z.number().int().optional(),
    from: z.string().regex(TIDY_UP_TIME_PATTERN).optional(),
    to: z.string().regex(TIDY_UP_TIME_PATTERN).optional()
  })
)

export const LookAroundCustomSchema = lazyZodSchema(() =>
  z
    .object({
      on: z.boolean(),
      intervalMinutes: z.number().int(),
      from: z.string().regex(TIDY_UP_TIME_PATTERN),
      to: z.string().regex(TIDY_UP_TIME_PATTERN)
    })
    .superRefine((custom, context) => {
      const problem = lookAroundCustomProblem(custom)
      if (problem) {
        context.addIssue({ code: 'custom', message: problem })
      }
    })
)

export function customSlotMinutes(custom: LookAroundCustom): number[] {
  const slots: number[] = []
  for (
    let at = minuteOfDay(custom.from);
    at <= minuteOfDay(custom.to);
    at += custom.intervalMinutes
  ) {
    slots.push(at)
  }
  return slots
}

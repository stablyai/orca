// Orca's cron dialect (vixie/POSIX):
// - `N/step` is the open-ended sequence `N-max/step`; a bare `N` is only itself (#15723).
// - A day field is restricted iff no term of it ranges over a star, so `1-31` restricts but
//   `*/2` does not (#15896). Restriction is lexical: the expanded set cannot tell `1-31` from
//   `*`. When both day fields are restricted the day matches on either; otherwise on both.
// - A field step is bounded by the count of distinct values the field holds; a step of 90 on
//   minutes is one value at :00, never "every 90 minutes" (#15895).
export type CronParseOptions = {
  /** Reject oversized steps and non-decimal numbers in new input, but preserve stored cadence instead of throwing on legacy rows mid-tick. */
  strictInput?: boolean
}

export const MONTH_NAMES: Record<string, number> = {
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12
}

export const DAY_NAMES: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
  SUN: 0,
  MON: 1,
  TUE: 2,
  WED: 3,
  THU: 4,
  FRI: 5,
  SAT: 6
}

// Cron numbers are decimal digits; stored rows keep Number()'s wider reading (`0x10` fires at :16).
function parseCronInteger(value: string, strictInput: boolean): number {
  return strictInput && !/^\d+$/.test(value) ? Number.NaN : Number(value)
}

function parseCronNumber(
  value: string,
  names: Record<string, number> | null,
  field: string,
  strictInput: boolean
): number {
  const normalized = value.toUpperCase()
  const named = names?.[normalized]
  const parsed = named ?? parseCronInteger(normalized, strictInput)
  if (!Number.isInteger(parsed)) {
    throw new Error(`Invalid cron ${field}.`)
  }
  return parsed
}

type CronField = {
  min: number
  max: number
  field: string
  names?: Record<string, number>
  normalize?: (value: number) => number
  // Bound by distinct values after aliases: weekday 0–7 holds seven days, so */8 is oversized.
  distinctValueCount?: number
  strictInput: boolean
}

function parseCronStep(stepPart: string | undefined, field: CronField): number {
  const step = stepPart === undefined ? 1 : parseCronInteger(stepPart, field.strictInput)
  if (!Number.isInteger(step) || step < 1) {
    throw new Error(`Invalid cron ${field.field}.`)
  }
  const domainSize = field.distinctValueCount ?? field.max - field.min + 1
  if (field.strictInput && step > domainSize) {
    throw new Error(`Cron ${field.field} step must be between 1 and ${domainSize}.`)
  }
  return step
}

/** The first and last value as written, before the field's own limits are checked. */
function parseCronRange(rangePart: string, hasStep: boolean, args: CronField): [number, number] {
  if (rangePart === '*') {
    return [args.min, args.max]
  }
  const names = args.names ?? null
  if (!rangePart.includes('-')) {
    const start = parseCronNumber(rangePart, names, args.field, args.strictInput)
    // `N/step` is the open-ended `N-max/step` sequence; a bare `N` is only itself.
    return [start, hasStep ? args.max : start]
  }
  const rangeParts = rangePart.split('-')
  if (rangeParts.length !== 2 || !rangeParts[0] || !rangeParts[1]) {
    throw new Error(`Invalid cron ${args.field}.`)
  }
  const [startPart, endPart] = rangeParts
  const start = parseCronNumber(startPart, names, args.field, args.strictInput)
  const end = parseCronNumber(endPart, names, args.field, args.strictInput)
  // A named SUN end means 7 only when the range would otherwise run backwards; a literal 0 stays 0.
  const isNamedSundayEnd =
    start > end && end === args.normalize?.(args.max) && args.names?.[endPart.toUpperCase()] === end
  return [start, isNamedSundayEnd ? args.max : end]
}

export function parseCronField(args: CronField & { value: string }): Set<number> {
  const result = new Set<number>()
  for (const rawPart of args.value.split(',')) {
    const part = rawPart.trim()
    if (!part) {
      throw new Error(`Invalid cron ${args.field}.`)
    }
    const stepParts = part.split('/')
    if (stepParts.length > 2) {
      throw new Error(`Invalid cron ${args.field}.`)
    }
    const [rangePart, stepPart] = stepParts
    if (!rangePart) {
      throw new Error(`Invalid cron ${args.field}.`)
    }
    const step = parseCronStep(stepPart, args)
    const [start, end] = parseCronRange(rangePart, stepPart !== undefined, args)
    const normalizedStart = args.normalize?.(start) ?? start
    const normalizedEnd = args.normalize?.(end) ?? end
    if (
      start < args.min ||
      start > args.max ||
      end < args.min ||
      end > args.max ||
      normalizedStart < args.min ||
      normalizedStart > args.max ||
      normalizedEnd < args.min ||
      normalizedEnd > args.max ||
      start > end
    ) {
      throw new Error(`Invalid cron ${args.field}.`)
    }
    for (let value = start; value <= end; value += step) {
      result.add(args.normalize?.(value) ?? value)
    }
  }
  if (result.size === 0) {
    throw new Error(`Invalid cron ${args.field}.`)
  }
  return result
}

export function hasNeighboringCronHours(hours: Set<number>): boolean {
  return [...hours].some((hour) => hours.has((hour + 1) % 24))
}

// Follow vixie/robfig star restriction, including */2, over ambiguous crontab prose; treating it as restricted flips AND to OR and fires ~8x more.
export function isCronFieldRestricted(field: string): boolean {
  return !field.split(',').some((term) => term.split('/')[0].trim() === '*')
}

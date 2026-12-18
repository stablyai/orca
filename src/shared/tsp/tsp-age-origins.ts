// `age` props count from when they were written, so a `set` of other props leaves the count running.
import { isTspRecord } from './tsp-prop-readers'

export type TspAgeOrigins = Readonly<Record<string, number>>

/** `origins` with `now` for each written prop carrying an age: `age` itself, or a record (`stats`, `tool`, `retry`) with one. */
export function stampTspAgeOrigins(
  origins: TspAgeOrigins,
  written: Readonly<Record<string, unknown>>,
  now: number
): TspAgeOrigins {
  let next: Record<string, number> | undefined
  for (const [key, value] of Object.entries(written)) {
    if (key === 'age' ? value !== null : isTspRecord(value) && 'age' in value) {
      next ??= { ...origins }
      next[key] = now
    }
  }
  return next ?? origins
}

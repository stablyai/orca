// The time zone a bot's Look around and Memory upkeep run in; without one, they follow its host's clock.
import * as z from 'zod'
import {
  isKnownTimeZone,
  unknownTimeZoneMessage
} from '../automations/scheduling/automation-schedule-calendar'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** The zone an edit names; null goes back to the computer's clock. */
export const BotTimezoneEditSchema = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .superRefine((timezone, ctx) => {
      if (!isKnownTimeZone(timezone)) {
        ctx.addIssue({ code: 'custom', message: unknownTimeZoneMessage(timezone) })
      }
    })
    .nullable()
)

/** The schedule, with its time zone only when it isn't the viewer's. */
export function scheduleInZone(schedule: string, timezone: string | undefined): string {
  return timezone === undefined || timezone === Intl.DateTimeFormat().resolvedOptions().timeZone
    ? schedule
    : `${schedule} · ${timezone}`
}

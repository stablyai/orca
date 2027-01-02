import type { EventName } from './telemetry-event-classification'
import {
  DAILY_USAGE_SUMMARY_COUNTERS,
  type DailyUsageSummaryCounter
} from './schemas/telemetry-usage-daily-event-schema'

export type DailyEventDeliveryRule = {
  readonly mode: 'daily'
  readonly counter: DailyUsageSummaryCounter
}

export type SingleEventDeliveryRule = {
  readonly mode: 'single'
  readonly maxPerDay: number
}

export type EventDeliveryRule = DailyEventDeliveryRule | SingleEventDeliveryRule

const DAILY_SUMMARY_COUNTER_SET: ReadonlySet<string> = new Set(DAILY_USAGE_SUMMARY_COUNTERS)

export function isValidEventDeliveryRule(value: unknown): value is EventDeliveryRule {
  if (value === null || typeof value !== 'object') {
    return false
  }
  const mode = 'mode' in value ? value.mode : undefined
  if (mode === 'daily') {
    const counter = 'counter' in value ? value.counter : undefined
    return (
      typeof counter === 'string' &&
      DAILY_SUMMARY_COUNTER_SET.has(counter) &&
      Object.keys(value).length === 2
    )
  }
  if (mode === 'single') {
    const maxPerDay = 'maxPerDay' in value ? value.maxPerDay : undefined
    return (
      typeof maxPerDay === 'number' &&
      Number.isInteger(maxPerDay) &&
      maxPerDay > 0 &&
      Object.keys(value).length === 2
    )
  }
  return false
}

// Existing keys on main are grandfathered; every newly added eventSchemas key must declare a rule here.
export const eventDeliveryRules: Readonly<Partial<Record<EventName, EventDeliveryRule>>> = {
  native_chat_send_cut: { mode: 'single', maxPerDay: 20 },
  promo_card_action: { mode: 'single', maxPerDay: 4 },
  slow_process_start: { mode: 'single', maxPerDay: 4 },
  appimage_copy_missing: { mode: 'single', maxPerDay: 1 },
  model_catalog_relist: { mode: 'single', maxPerDay: 20 },
  profile_save_stuck: { mode: 'single', maxPerDay: 2 },
  antigravity_access_suspended: { mode: 'single', maxPerDay: 1 }
}

export function getEventDeliveryRule(
  name: EventName,
  rules: Readonly<Partial<Record<EventName, EventDeliveryRule>>> = eventDeliveryRules
): EventDeliveryRule | undefined {
  return Object.hasOwn(rules, name) ? rules[name] : undefined
}

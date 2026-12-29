import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { AutomaticAccountSwitchSettings } from './host-owned-settings'

export const AUTOMATIC_SWITCH_SETTING_KEYS = [
  'automaticAccountSwitching',
  'automaticAccountFiveHourPercent',
  'automaticAccountWeeklyPercent',
  'pausedAccounts'
] as const

/** What decides an early switch, and when a pick last overrode older usage. */
export type ProactiveSwitchSettingKey =
  | 'automaticAccountSwitching'
  | 'automaticAccountFiveHourPercent'
  | 'automaticAccountWeeklyPercent'
  | 'proactiveSwitchFloors'

export const UsageThresholdSchema = lazyZodSchema(() => z.number().int().min(1).max(99).nullable())
export function proactiveSwitchEnabled(settings: AutomaticAccountSwitchSettings): boolean {
  const valid = (value: number | null | undefined) =>
    value != null && Number.isInteger(value) && value >= 1 && value <= 99
  return (
    settings.automaticAccountSwitching === true &&
    (valid(settings.automaticAccountFiveHourPercent) ||
      valid(settings.automaticAccountWeeklyPercent))
  )
}

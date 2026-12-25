// A look-around schedule as people read it; the desktop and the phone both say it here.
import { formatTidyUpTime } from '../soul-memory/bot-tidy-up'
import {
  deviceTimeZone,
  lookAroundCustomOf,
  type BotLookAround,
  type LookAroundEvery
} from './bot-look-around'

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

/** "9:00 AM" for an "HH:MM" on the setting's own clock, in the viewer's language. */
export type LookAroundClock = (time: string) => string

/** The clock in a locale; `undefined` is the device's own. */
export function lookAroundIntlClock(intlLocale: string | undefined): LookAroundClock {
  return (time) =>
    formatTidyUpTime(time, (date, options) =>
      new Intl.DateTimeFormat(intlLocale, options).format(date)
    )
}

const defaultClock = lookAroundIntlClock(undefined)

/** "Every 4 hours, 8 AM to 8 PM", or the custom hours: "Every 30 minutes, 9:00 AM to 6:00 PM". */
export function lookAroundEveryLabel(
  setting: Pick<BotLookAround, 'every' | 'custom'>,
  t: Translate,
  clock: LookAroundClock = defaultClock
): string {
  const custom = lookAroundCustomOf(setting)
  if (custom) {
    const times = { from: clock(custom.from), to: clock(custom.to) }
    const hours = custom.intervalMinutes / 60
    if (hours === 1) {
      return t('bots.lookAroundEvery.customHour', 'Every hour, {{from}} to {{to}}', times)
    }
    return Number.isInteger(hours)
      ? t('bots.lookAroundEvery.customHours', 'Every {{hours}} hours, {{from}} to {{to}}', {
          ...times,
          hours
        })
      : t('bots.lookAroundEvery.customMinutes', 'Every {{minutes}} minutes, {{from}} to {{to}}', {
          ...times,
          minutes: custom.intervalMinutes
        })
  }
  switch (setting.every) {
    case 'every-2h':
      return t('bots.lookAroundEvery.every2h', 'Every 2 hours, 8 AM to 8 PM')
    case 'twice-daily':
      return t('bots.lookAroundEvery.twiceDaily', 'Twice a day, 8 AM and 1 PM')
    case 'mornings':
      return t('bots.lookAroundEvery.mornings', 'Each morning at 8 AM')
    case 'every-4h':
      return t('bots.lookAroundEvery.every4h', 'Every 4 hours, 8 AM to 8 PM')
  }
}

/** A choice's own label, for the list: the presets, then Custom. */
export function lookAroundChoiceLabel(
  choice: LookAroundEvery | 'custom',
  t: Translate,
  clock?: LookAroundClock
): string {
  return choice === 'custom'
    ? t('bots.lookAroundEvery.custom', 'Custom…')
    : lookAroundEveryLabel({ every: choice }, t, clock)
}

/** The schedule, with the setting's zone after it when that is not this device's, since its hours
 *  would read as local ones. */
export function lookAroundEveryInZone(
  setting: Pick<BotLookAround, 'every' | 'custom' | 'timeZone'>,
  t: Translate,
  clock?: LookAroundClock
): string {
  const schedule = lookAroundEveryLabel(setting, t, clock)
  return setting.timeZone && setting.timeZone !== deviceTimeZone()
    ? t('bots.lookAroundEvery.inZone', '{{schedule}} ({{zone}})', {
        schedule,
        zone: setting.timeZone
      })
    : schedule
}

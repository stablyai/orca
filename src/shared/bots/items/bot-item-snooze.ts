// Snoozing an item: the owner hides it until a time, keeping its status. The presets resolve in the
// snoozing device's own time zone; the host stores the instant.

/** The latest a snooze may reach, so a typo can't hide an item for years. */
export const BOT_ITEM_SNOOZE_MAX_MS = 366 * 24 * 60 * 60_000

export type BotItemSnoozePresetId = 'hour' | 'later' | 'tomorrow' | 'monday' | 'week'

export type BotItemSnoozePreset = {
  id: BotItemSnoozePresetId
  at: number
  /** The hour, and Later today in the evening, read "In 3 hours"; the rest go by their own name. */
  inHours?: number
}

const HOUR_MS = 60 * 60_000
const MORNING_HOUR = 9
const EVENING_HOUR = 18
// Past this hour, 6 PM is too close to be "later", so Later today is three hours out.
const LATER_CUTOFF_HOUR = 17
const LATER_HOURS = 3

function at(day: Date, hour: number): number {
  const time = new Date(day)
  time.setHours(hour, 0, 0, 0)
  return time.getTime()
}

/** In 1 hour, Later today, Tomorrow 9 AM and Monday 9 AM (next week on a Monday, none on a Sunday),
 *  local time. */
export function botItemSnoozePresets(now: number): BotItemSnoozePreset[] {
  const today = new Date(now)
  const later: BotItemSnoozePreset =
    today.getHours() < LATER_CUTOFF_HOUR
      ? { id: 'later', at: at(today, EVENING_HOUR) }
      : {
          id: 'later',
          at: at(today, today.getHours() + LATER_HOURS + (today.getMinutes() > 0 ? 1 : 0)),
          inHours: LATER_HOURS
        }
  const tomorrow = new Date(today)
  tomorrow.setDate(today.getDate() + 1)
  const monday = new Date(today)
  monday.setDate(today.getDate() + ((8 - today.getDay()) % 7 || 7))
  const tomorrowAt = at(tomorrow, MORNING_HOUR)
  const mondayAt = at(monday, MORNING_HOUR)
  return [
    { id: 'hour', at: now + HOUR_MS, inHours: 1 },
    later,
    { id: 'tomorrow', at: tomorrowAt },
    ...(mondayAt === tomorrowAt ? [] : [{ id: 'monday' as const, at: mondayAt }])
  ]
}

/** When a chosen preset wakes the item: the hour counts from the choice, not from the menu opening. */
export function botItemSnoozePresetUntil(preset: BotItemSnoozePreset): number {
  return preset.id === 'hour' ? Date.now() + HOUR_MS : preset.at
}

/** The desktop picker's presets: the menu's own, then the same time of morning a week out. On a
 *  Monday both land on next Monday, so only In a week stays. */
export function botItemSnoozePickerPresets(now: number): BotItemSnoozePreset[] {
  const week = new Date(now)
  week.setDate(week.getDate() + 7)
  const inAWeek = at(week, MORNING_HOUR)
  return [
    ...botItemSnoozePresets(now).filter((preset) => preset.at !== inAWeek),
    { id: 'week', at: inAWeek }
  ]
}

export const BOT_ITEM_SNOOZE_SLOT_MINUTES = 15
export const BOT_ITEM_SNOOZE_DEFAULT_MINUTES = MORNING_HOUR * 60

/** `minutes` past local midnight of `day`'s date. */
export function botItemSnoozeAt(day: Date, minutes: number): number {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes).getTime()
}

/** Quarter hours on `day` still ahead of `now` and within the cap; a DST gap's hour has none. */
export function botItemSnoozeSlots(day: Date, now: number): number[] {
  const slots: number[] = []
  for (let minutes = 0; minutes < 24 * 60; minutes += BOT_ITEM_SNOOZE_SLOT_MINUTES) {
    const until = botItemSnoozeAt(day, minutes)
    const wall = new Date(until)
    if (
      until > now &&
      until <= now + BOT_ITEM_SNOOZE_MAX_MS &&
      wall.getHours() * 60 + wall.getMinutes() === minutes
    ) {
      slots.push(minutes)
    }
  }
  return slots
}

/** `minutes` if that slot is still open on `day`, else the next open one; null when the day has none. */
export function botItemSnoozeSlotOn(day: Date, minutes: number, now: number): number | null {
  const slots = botItemSnoozeSlots(day, now)
  return slots.find((slot) => slot >= minutes) ?? slots.at(-1) ?? null
}

/** The first and last days with an open slot, at local midnight. */
export function botItemSnoozeDayRange(now: number): { first: Date; last: Date } {
  const first = new Date(now)
  first.setHours(0, 0, 0, 0)
  if (botItemSnoozeSlots(first, now).length === 0) {
    first.setDate(first.getDate() + 1)
  }
  const last = new Date(now + BOT_ITEM_SNOOZE_MAX_MS)
  last.setHours(0, 0, 0, 0)
  return { first, last }
}

const SNOOZE_TIME_TODAY: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }
const SNOOZE_TIME_WEEK: Intl.DateTimeFormatOptions = {
  weekday: 'short',
  hour: 'numeric',
  minute: '2-digit'
}
const SNOOZE_TIME_DATE: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit'
}

/** How a wake time reads: "6:00 PM" today, "Thu 9:00 AM" within the week, else "Nov 30, 9:00 AM". */
export function botItemSnoozeTimeFormat(until: number, now: number): Intl.DateTimeFormatOptions {
  const day = new Date(until)
  const today = new Date(now)
  if (day.toDateString() === today.toDateString()) {
    return SNOOZE_TIME_TODAY
  }
  return until - now < 6 * 24 * 60 * 60_000 ? SNOOZE_TIME_WEEK : SNOOZE_TIME_DATE
}

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

/** A preset's name in menus and sheets. */
export function botItemSnoozePresetName(preset: BotItemSnoozePreset, t: Translate): string {
  switch (preset.id) {
    case 'hour':
    case 'later':
      return preset.inHours
        ? t('bots.items.snooze.inHours', 'In {{count}} hours', {
            count: preset.inHours,
            defaultValue_one: 'In {{count}} hour'
          })
        : t('bots.items.snooze.later', 'Later today')
    case 'tomorrow':
      return t('bots.items.snooze.tomorrow', 'Tomorrow')
    case 'monday':
      return t('bots.items.snooze.monday', 'Monday')
    case 'week':
      return t('bots.items.snooze.week', 'In a week')
  }
}

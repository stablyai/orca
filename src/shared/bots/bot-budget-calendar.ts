import {
  automationScheduleCalendar,
  isKnownTimeZone
} from '../automations/scheduling/automation-schedule-calendar'

export function requireBotBudgetTimestamp(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > 8_640_000_000_000_000) {
    throw new Error('Invalid budget timestamp')
  }
}

export function requireBotBudgetAmount(value: number, zero = false): void {
  if (!Number.isSafeInteger(value) || value < (zero ? 0 : 1)) {
    throw new Error('Budget amounts must be safe integer micro-USD')
  }
}

export function botBudgetDay(now: number, timezone: string): { start: number; end: number } {
  requireBotBudgetTimestamp(now)
  if (!timezone || /^[+-]/.test(timezone) || !isKnownTimeZone(timezone)) {
    throw new Error('Choose a valid IANA budget time zone')
  }
  const calendar = automationScheduleCalendar(timezone)
  const start = calendar.startOfDay(now)
  const end = calendar.addDays(start, 1)
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || !(start <= now && now < end)) {
    throw new Error('The budget day could not be resolved')
  }
  return { start, end }
}

export function parseBotBudgetUsd(value: string): number {
  const match = /^(0|[1-9]\d{0,9})(?:\.(\d{1,6}))?$/.exec(value)
  if (!match) {
    throw new Error('Use a positive USD decimal with at most six fractional digits')
  }
  const amount = BigInt(match[1]) * 1_000_000n + BigInt((match[2] ?? '').padEnd(6, '0'))
  if (amount === 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('The USD budget is outside the supported range')
  }
  return Number(amount)
}

export function formatBotBudgetUsd(amount: number): string {
  requireBotBudgetAmount(amount, true)
  const micros = BigInt(amount)
  const whole = micros / 1_000_000n
  const fraction = (micros % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : String(whole)
}

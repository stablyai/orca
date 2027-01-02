export type HourCycle = 'h12' | 'h23'

const SYSTEM_HOUR_CYCLE_ARGUMENT_PREFIX = '--orca-system-hour-cycle='

export function formatSystemHourCycleArgument(hourCycle: HourCycle): string {
  return `${SYSTEM_HOUR_CYCLE_ARGUMENT_PREFIX}${hourCycle}`
}

export function parseSystemHourCycleArgument(argv: readonly string[]): HourCycle | undefined {
  const value = argv
    .find((arg) => arg.startsWith(SYSTEM_HOUR_CYCLE_ARGUMENT_PREFIX))
    ?.slice(SYSTEM_HOUR_CYCLE_ARGUMENT_PREFIX.length)
  return value === 'h12' || value === 'h23' ? value : undefined
}

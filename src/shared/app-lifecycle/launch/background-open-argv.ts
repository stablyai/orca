/** `orca open` launches carry this so Orca shows its window without taking the foreground. */
export const BACKGROUND_OPEN_ARG = '--orca-background-open'

/** Desktop startup flags that launch Orca hidden in the background without an initial window flash. */
export const START_HIDDEN_ARGS = ['--start-hidden', '--minimized'] as const

export function argvRequestsBackgroundOpen(argv: readonly string[]): boolean {
  return argv.includes(BACKGROUND_OPEN_ARG)
}

export function argvRequestsStartHidden(argv: readonly string[]): boolean {
  return argv.some((arg) => arg === '--start-hidden' || arg === '--minimized')
}

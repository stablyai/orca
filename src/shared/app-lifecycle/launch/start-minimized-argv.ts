import { BACKGROUND_OPEN_ARG } from './background-open-argv'

/** Login-item launches carry this so Orca starts hidden in tray/menu bar (or minimized on Linux). */
export const START_MINIMIZED_ARG = '--orca-start-minimized'

export function argvRequestsStartMinimized(argv: readonly string[]): boolean {
  return argv.includes(START_MINIMIZED_ARG)
}

export function withoutInitialWindowPresentationArgs(argv: readonly string[]): string[] {
  return argv.filter((arg) => arg !== BACKGROUND_OPEN_ARG && arg !== START_MINIMIZED_ARG)
}

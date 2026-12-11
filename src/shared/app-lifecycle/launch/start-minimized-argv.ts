/** Login-item launches carry this so Orca starts hidden in tray/menu bar (or minimized on Linux). */
export const START_MINIMIZED_ARG = '--orca-start-minimized'

export function argvRequestsStartMinimized(argv: readonly string[]): boolean {
  return argv.includes(START_MINIMIZED_ARG)
}

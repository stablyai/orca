/** One rule for every path that sees a shell command finish: main facts (local, SSH, parked, paired hosts) and renderer byte scans. */

export const DEFAULT_LONG_RUNNING_COMMAND_SECONDS = 30
export const MIN_LONG_RUNNING_COMMAND_SECONDS = 1
export const MAX_LONG_RUNNING_COMMAND_SECONDS = 24 * 60 * 60

/** A shell command's run from its OSC 133;C to its D. */
export type TerminalCommandRun = {
  /** When the command started (epoch ms); with the pane it names this run once. */
  startedAt: number
  durationMs: number
  /** The command took the alternate screen (vim, less, htop): the person was driving it. */
  alternateScreen?: true
  /** Main saw an agent in the pane when the command finished. */
  agent?: true
}

/** Shell status for a Ctrl+C: the person stopped it themselves. */
const SIGINT_EXIT_CODE = 130

export function isLongRunningCommandNotice(args: {
  run: TerminalCommandRun | undefined
  exitCode: number | null
  thresholdSeconds: number
  /** Agent CLIs announce their own completion. */
  ranAgent: boolean
}): boolean {
  const { run } = args
  return (
    run !== undefined &&
    !run.alternateScreen &&
    !run.agent &&
    !args.ranAgent &&
    args.exitCode !== SIGINT_EXIT_CODE &&
    run.durationMs >= args.thresholdSeconds * 1000
  )
}

export function measureCommandRun(
  startedAt: number | undefined,
  alternateScreen: boolean,
  now = Date.now()
): TerminalCommandRun | undefined {
  if (startedAt === undefined) {
    return undefined
  }
  return {
    startedAt,
    durationMs: Math.max(0, now - startedAt),
    ...(alternateScreen ? { alternateScreen: true as const } : {})
  }
}

const ALTERNATE_SCREEN_MODES = new Set(['47', '1047', '1049'])
const ALTERNATE_SCREEN_CARRY_MAX = 32

/** Scans one pass (no backtracking) for `ESC[?…h` setting mode 47/1047/1049; `carry` is an unfinished tail to prepend to the next chunk. */
export function scanAlternateScreenEnter(
  data: string,
  carry = ''
): { entered: boolean; carry: string } {
  const text = carry + data
  let from = 0
  for (;;) {
    const start = text.indexOf('\x1b[?', from)
    if (start === -1) {
      return {
        entered: false,
        carry: text.endsWith('\x1b[') ? '\x1b[' : text.endsWith('\x1b') ? '\x1b' : ''
      }
    }
    let end = start + 3
    while (end < text.length) {
      const code = text.charCodeAt(end)
      if (!(code >= 48 && code <= 57) && code !== 59) {
        break
      }
      end++
    }
    if (end === text.length) {
      const tail = text.slice(start)
      return { entered: false, carry: tail.length <= ALTERNATE_SCREEN_CARRY_MAX ? tail : '' }
    }
    if (
      text[end] === 'h' &&
      text
        .slice(start + 3, end)
        .split(';')
        .some((mode) => ALTERNATE_SCREEN_MODES.has(mode))
    ) {
      return { entered: true, carry: '' }
    }
    from = end
  }
}

export function normalizeLongRunningCommandSeconds(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw)
    ? Math.min(
        MAX_LONG_RUNNING_COMMAND_SECONDS,
        Math.max(MIN_LONG_RUNNING_COMMAND_SECONDS, Math.round(raw))
      )
    : DEFAULT_LONG_RUNNING_COMMAND_SECONDS
}

/** "35s", "2m 14s", "1h 3m".
 * shortcut: unit letters are English in every locale; switch to Intl.DurationFormat (narrow) once the bundled Electron ships it. */
export function formatCommandDuration(durationMs: number): string {
  const totalSeconds = Math.round(durationMs / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`
  }
  if (minutes > 0) {
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`
  }
  return `${seconds}s`
}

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

const ALTERNATE_SCREEN_MODES = new Set(['47', '1047', '1049'])
// oxlint-disable-next-line no-control-regex -- terminal escape sequences require control chars
const PRIVATE_MODES_SET = /\x1b\[\?([\d;]*)h/g
// oxlint-disable-next-line no-control-regex -- terminal escape sequences require control chars
const UNFINISHED_PRIVATE_MODES = /\x1b(?:\[(?:\?[\d;]{0,29})?)?$/

/** A shell command between its OSC 133;C and D; main's facts and the renderer's byte scan measure it alike. */
export class RunningTerminalCommand {
  private readonly startedAt = Date.now()
  private alternateScreen = false
  /** An escape the last chunk left unfinished, so an enable split across chunks still counts. */
  private carry = ''

  /** Call after the chunk's markers: a chunk can start a command and enter its alternate screen. */
  noteOutput(data: string): void {
    if (this.alternateScreen || (this.carry === '' && !data.includes('\x1b'))) {
      return
    }
    const text = this.carry + data
    for (const [, modes] of text.matchAll(PRIVATE_MODES_SET)) {
      if (modes.split(';').some((mode) => ALTERNATE_SCREEN_MODES.has(mode))) {
        this.alternateScreen = true
        return
      }
    }
    this.carry = UNFINISHED_PRIVATE_MODES.exec(text)?.[0] ?? ''
  }

  /** Bytes are missing: a half-written enable must not join what comes after them. */
  noteGap(): void {
    this.carry = ''
  }

  finish(): TerminalCommandRun {
    return {
      startedAt: this.startedAt,
      durationMs: Math.max(0, Date.now() - this.startedAt),
      ...(this.alternateScreen ? { alternateScreen: true } : {})
    }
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

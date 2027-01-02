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
  /** Main saw an agent in the pane when the command finished, or one reported or set its title while it ran. */
  agent?: true
}

const ALTERNATE_SCREEN_MODES = new Set(['47', '1047', '1049'])
// oxlint-disable-next-line no-control-regex -- terminal escape sequences require control chars
const PRIVATE_MODES_SET = /\x1b\[\?([\d;]*)h/g
// oxlint-disable-next-line no-control-regex -- terminal escape sequences require control chars
const UNFINISHED_PRIVATE_MODES = /\x1b(?:\[(?:\?[\d;]{0,29})?)?$/

/** A shell command between its OSC 133;C and D. */
export class RunningTerminalCommand {
  private readonly startedAt = Date.now()
  private alternateScreen = false
  private agent = false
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

  noteAgent(): void {
    this.agent = true
  }

  /** Bytes are missing: a half-written enable must not join what comes after them. */
  noteGap(): void {
    this.carry = ''
  }

  finish(): TerminalCommandRun {
    return {
      startedAt: this.startedAt,
      durationMs: Math.max(0, Date.now() - this.startedAt),
      ...(this.alternateScreen ? { alternateScreen: true } : {}),
      ...(this.agent ? { agent: true } : {})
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

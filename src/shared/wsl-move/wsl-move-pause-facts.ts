import type { WslMoveLiveTerminalKind } from './wsl-move-live-terminal'
import type { WslMoveOtherDaemon } from './wsl-move-other-daemon'
import type { WslMoveMissingWorkspaceReason, WslMovePauseReason } from './wsl-move-pause-reason'
import type { WslMoveTerminalStopCause } from './wsl-move-terminal-stop-cause'

/** What a failed pause tells the refusal. A fact for telemetry alone stays out: this reaches the window. */
export type WslMovePauseFacts = {
  /** For telemetry too; absent when no fixed code fits. */
  pauseReason?: WslMovePauseReason
  /** With the pause reason `terminals_live`, for telemetry. */
  liveTerminal?: WslMoveLiveTerminalKind
  /** With the pause reason `terminal_stop`, for telemetry. */
  terminalStopCause?: WslMoveTerminalStopCause
  /** With the pause reason `workspace_not_found`, for telemetry. */
  missingWorkspaceReason?: WslMoveMissingWorkspaceReason
  /** The tabs of the terminals in the way, for the user only. */
  terminalNames?: string[]
  /** The second window that could not pause, for the user only. */
  windowTitle?: string
  /** With `exit_other_daemon`. */
  otherDaemon?: WslMoveOtherDaemon
}

const FACT_NAMES: { [Name in keyof WslMovePauseFacts]-?: Name } = {
  pauseReason: 'pauseReason',
  liveTerminal: 'liveTerminal',
  terminalStopCause: 'terminalStopCause',
  missingWorkspaceReason: 'missingWorkspaceReason',
  terminalNames: 'terminalNames',
  windowTitle: 'windowTitle',
  otherDaemon: 'otherDaemon'
}

/** Only the pause facts of `source`, without the empty ones. */
export function wslMovePauseFacts(source: WslMovePauseFacts): WslMovePauseFacts {
  const facts: WslMovePauseFacts = {}
  const keep = <Name extends keyof WslMovePauseFacts>(name: Name): void => {
    if (source[name]?.length) {
      facts[name] = source[name]
    }
  }
  for (const name of Object.values(FACT_NAMES)) {
    keep(name)
  }
  return facts
}

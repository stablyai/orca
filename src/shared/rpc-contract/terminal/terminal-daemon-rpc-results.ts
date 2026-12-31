import type { PtyProcessCeilingState } from '../../terminal/pty/native-process/pty-process-ceiling-state'
import type { TerminalLimitStatus } from '../../terminal/runtime-policy/terminal-limit-policy'

export type SeveredDaemonIncarnation = {
  pid: number
  linuxStartTicks: string
  bootId: string
}

/** Counts all running terminals a restart would end, including the local fallback. */
export type SeveredDaemonStatus = SeveredDaemonIncarnation & { liveSessionCount: number | null }

export type SeveredDaemonRestartResult =
  | { status: 'restarted'; killedCount: number }
  /** Refuse a replaced or unverified incarnation without killing it. */
  | { status: 'refused'; reason: 'not-severed' | 'replaced' | 'unverifiable' }

export type TerminalDaemonLivenessReport = {
  verdict: 'live' | 'unverifiable' | 'exited'
  pid: number | null
  detail: string
  /** Only for a live daemon: a dead one's record says nothing about the next one. */
  processCeiling: PtyProcessCeilingState | null
}

export type TerminalDaemonRpcResults = {
  'terminalDaemon.limit': TerminalLimitStatus | null
  'terminalDaemon.restartSevered': SeveredDaemonRestartResult
  'terminalDaemon.setLimit': TerminalLimitStatus | null
  'terminalDaemon.severedStatus': {
    severed: SeveredDaemonStatus | null
    /** Absent from hosts that predate the liveness report. */
    daemon?: TerminalDaemonLivenessReport
  }
}

/** Shared markers and IPC ack contract for hidden-to-visible terminal resize round-trip timing. */

export type TerminalResizeRoundTripTrigger = 'visibilitychange' | 'system-resumed' | 'pane-visible'

export type TerminalResizeRoundTripVia = 'daemon' | 'local'

export const TERMINAL_RESIZE_ROUNDTRIP_BREADCRUMBS = {
  sent: 'resize-rt:sent',
  received: 'resize-rt:received',
  applied: 'resize-rt:applied',
  ackSent: 'resize-rt:ack-sent',
  ackReceived: 'resize-rt:ack-received'
} as const

export const TERMINAL_RESIZE_ROUNDTRIP_ACK_TIMEOUT_MS = 5_000

export type PtyResizeAckPayload = {
  id: string
  traceId: number
  applied: boolean
  via?: TerminalResizeRoundTripVia
  applyMs?: number
  daemonReceivedAtMs?: number
  daemonApplyMs?: number
  mainDurationMs?: number
  reason?: string
}

export type PtyResizeRoundTripApi = {
  resize: (id: string, cols: number, rows: number, traceId?: number) => void
  onResizeAck?: (callback: (payload: PtyResizeAckPayload) => void) => () => void
}

export function roundDiagnosticDurationMs(durationMs: number): number {
  if (!Number.isFinite(durationMs) || durationMs < 0) {
    return 0
  }
  return Math.round(durationMs * 10) / 10
}

import type { TerminalForegroundObservation } from './terminal-foreground-observation'
import type { RemoteForegroundEvidence } from '../foreground/foreground-process-evidence'
import type { HostShellLifecycleObservation } from '../../../terminal-shell-lifecycle'
import { errorMessage } from '../../../errors/error-message'

/** Keep unverifiable distinct from no-children; legacy booleans collapsed failed inspection and Windows relay defaults into false, bypassing close guards. */
export type PtyChildProcessVerdict = 'children' | 'no-children' | 'unverifiable'
export type PtyRunningWorkObservation = 'running' | 'idle' | 'unverifiable'

/** Reasons the renderer could not observe the execution host. */
export type ClientOnlyUnverifiableReason =
  | 'transport_loss'
  | 'timeout'
  | 'terminal_gone'
  | 'old_host'

/** Forbid host identity on renderer-only verdicts so transport failures cannot masquerade as host observations. */
export type ClientOnlyUnverifiableInspection = {
  shellLifecycle?: never
  foregroundProcess: null
  hasChildProcesses: false
  verdict: 'unverifiable'
  reason: string
  foregroundObservation?: never
  foregroundProcessEvidence?: never
  childProcessEvidence?: never
  runningWork?: never
  authorityGeneration?: never
  observationEpoch?: never
  capturedAgeMs?: never
  ptyId?: never
  ptyIncarnationId?: never
  foregroundExitWatched?: never
  idleShellProven?: never
  foregroundCommandLines?: never
  codexAccount?: never
}

/** Account ids; null is the system default. */
export type TerminalCodexAccount = { launchId: string | null; selectedId: string | null }

/** Compatibility-shaped host/local inspection returned by the inspect RPC. */
export type HostProcessInspection = {
  shellLifecycle?: HostShellLifecycleObservation
  foregroundObservation?: TerminalForegroundObservation
  foregroundProcess: string | null
  hasChildProcesses: boolean
  /** Optional on old hosts; the renderer treats an omitted field as old-host unverifiable. */
  foregroundProcessEvidence?: RemoteForegroundEvidence
  /** Absent on hosts that predate the member, and on answers the host did not pay to observe. */
  childProcessEvidence?: PtyChildProcessVerdict
  /** Decision-time evidence for the exact incarnation. Older hosts may omit it. */
  runningWork?: PtyRunningWorkObservation
  /** The host will report this foreground process's exit as an event; absent where it cannot (older hosts too). */
  foregroundExitWatched?: true
  /** The host proved the shell alone in front with nothing running; absent means it could not (older hosts too). */
  idleShellProven?: true
  /** Observed argv strings of live foreground process(es) when the host read them; absent on older hosts or when unreadable. */
  foregroundCommandLines?: readonly string[]
  /** Which Codex account the terminal started on and which its lane now selects; absent when not recorded, for teammates and on older hosts. */
  codexAccount?: TerminalCodexAccount
  verdict?: never
  reason?: never
}

export type TerminalProcessInspection = HostProcessInspection | ClientOnlyUnverifiableInspection

export function clientOnlyUnverifiableInspection(reason: string): ClientOnlyUnverifiableInspection {
  return {
    foregroundProcess: null,
    hasChildProcesses: false,
    verdict: 'unverifiable',
    reason
  }
}

export function isClientOnlyUnverifiableInspection(
  value: unknown
): value is ClientOnlyUnverifiableInspection {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { verdict?: unknown }).verdict === 'unverifiable'
  )
}

/** Classify host-observation failures only; unexpected programming errors remain throws. */
export function classifyTerminalProcessInspectionFailure(
  error: unknown
): ClientOnlyUnverifiableReason | null {
  const message = errorMessage(error)
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code)
      : ''
  if (
    code === 'terminal_handle_stale' ||
    code === 'terminal_exited' ||
    code === 'terminal_gone' ||
    code === 'no_connected_pty' ||
    message.includes('terminal_handle_stale') ||
    message.includes('terminal_exited') ||
    message.includes('terminal_gone') ||
    message.includes('no_connected_pty') ||
    message.startsWith('Session not found: ') ||
    /PTY\s+"[^"]+"\s+not found/i.test(message)
  ) {
    return 'terminal_gone'
  }
  if (
    code === 'SSH_MUX_REQUEST_TIMEOUT' ||
    code === 'request_timeout' ||
    code === 'rpc_timeout' ||
    code === 'deadline_exceeded' ||
    /\b(?:timed?\s*out|timeout)\b/i.test(message)
  ) {
    return 'timeout'
  }
  if (
    code === 'rpc_method_not_found' ||
    code === 'unsupported_method' ||
    /(?:method|inspectProcess).*not found|unsupported.*(?:method|inspect)/i.test(message)
  ) {
    return 'old_host'
  }
  if (
    (error instanceof Error &&
      (error.name === 'DaemonConnectionLostError' ||
        error.name === 'DaemonRequestNotWrittenError')) ||
    code === 'CONNECTION_LOST' ||
    code === 'DISPOSED' ||
    code === 'socket_closed' ||
    code === 'connection_closed' ||
    code === 'transport_closed' ||
    code === 'runtime_unavailable' ||
    code === 'remote_runtime_unavailable' ||
    /(?:connection\s+(?:lost|closed)|socket\s+(?:closed|lost)|terminal\s+closed|runtime\s+unavailable|reconnecting|multiplexer\s+disposed|request\s+closed)/i.test(
      message
    )
  ) {
    return 'transport_loss'
  }
  return null
}

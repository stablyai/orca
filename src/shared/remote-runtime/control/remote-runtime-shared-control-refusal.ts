import type { RemoteRuntimeClientError } from '../remote-runtime-client-error'
import { channelRefusalEndsRetry } from './remote-runtime-authenticated-channel'
import { remoteRuntimeUnavailableError } from '../requests/remote-runtime-request-frames'
import type { SharedControlSocketGeneration } from './remote-runtime-shared-control-socket-generation'
import type {
  SharedControlLogicalSubscription,
  SharedControlReadyWaiter
} from './remote-runtime-shared-control-types'
import { rejectSharedControlReadyWaiters } from './remote-runtime-shared-control-state'

/** After token refusal, a pairing-capable owner takes recovery; waiting callers see a reconnecting connection. */
export function closeSharedControlAfterError(args: {
  refused: RemoteRuntimeClientError
  socketGeneration: number
  generation: SharedControlSocketGeneration
  onAuthenticationRejected: (() => Promise<'retry' | 'stop' | null> | null) | undefined
  everReady: boolean
  subscriptions: Map<string, SharedControlLogicalSubscription<unknown>>
  closeSocket: (error: RemoteRuntimeClientError) => void
  markError: (message: string) => void
  isClosed: () => boolean
  readyWaiters: SharedControlReadyWaiter[]
  retry: (terminal?: boolean) => void
  publishDiagnostics: () => void
}): void {
  // Why current only: a racing close of a retired socket must not start a second recovery.
  const recovery =
    args.refused.code === 'unauthorized' && args.generation.isCurrent(args.socketGeneration)
      ? (args.onAuthenticationRejected?.() ?? null)
      : null
  const error = recovery
    ? remoteRuntimeUnavailableError('Remote Orca runtime refused this pairing; pairing again.')
    : args.refused
  const terminal =
    !recovery &&
    channelRefusalEndsRetry(args.refused) &&
    args.generation.isCurrent(args.socketGeneration)
  const closedGeneration = args.socketGeneration + 1
  if (
    !args.generation.acceptClose({
      generation: args.socketGeneration,
      error,
      everReady: args.everReady,
      subscriptions: args.subscriptions,
      closeSocket: () => args.closeSocket(error),
      // Keep close diagnostics' attempt, then settle early callbacks and reset subscriber demand.
      beforeSubscriberNotification: terminal
        ? () => {
            if (args.generation.isCurrent(closedGeneration)) {
              args.retry(true)
              rejectSharedControlReadyWaiters(args.readyWaiters, args.refused)
            }
          }
        : undefined
    })
  ) {
    return
  }
  args.markError(error.message)
  if (!recovery) {
    if (!terminal) {
      args.retry()
    }
    args.publishDiagnostics()
    return
  }
  // Recover only while closed: an on-demand open may have started. Failed recovery falls back to retry.
  void recovery
    .catch(() => 'retry' as const)
    .then((next) => {
      if (next === 'stop') {
        if (args.generation.isCurrent(closedGeneration)) {
          args.retry(true)
          rejectSharedControlReadyWaiters(args.readyWaiters, args.refused)
        }
        args.publishDiagnostics()
        return
      }
      if (
        (next === 'retry' || next === null) &&
        args.isClosed() &&
        args.generation.isCurrent(closedGeneration)
      ) {
        args.retry()
        args.publishDiagnostics()
      }
    })
  args.publishDiagnostics()
}

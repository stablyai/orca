import type { CliStatusResult, RuntimeStatus } from './runtime-session-contracts'
import type { RuntimeRpcSuccess } from '../rpc/runtime-rpc-envelope'
import { runtimeHostConnectionState } from '../host-status/runtime-host-connection-state'

export function resolveDesktopWindowStatus(
  status: RuntimeStatus
): CliStatusResult['app']['desktopWindowStatus'] {
  if (status.desktopWindowStatus) {
    return status.desktopWindowStatus
  }
  // Older runtimes omit explicit status; a positive Electron window ID still proves graph ownership.
  return status.authoritativeWindowId !== null && status.authoritativeWindowId > 0
    ? 'available'
    : undefined
}

// Remote status describes the target app: only available proves a live graph-owning renderer, distinguishing desktop from headless serve (STA-4792). Remote PID remains unknown.
export function projectRemoteAppStatus(status: RuntimeStatus): CliStatusResult['app'] {
  const desktopWindowStatus = resolveDesktopWindowStatus(status)
  return {
    running: desktopWindowStatus === 'available',
    pid: null,
    ...(desktopWindowStatus ? { desktopWindowStatus } : {})
  }
}

/** The CLI status of a remote target, read from that target's own `status.get` reply. */
export function projectRemoteCliStatus(
  response: RuntimeRpcSuccess<RuntimeStatus>,
  environment: string
): RuntimeRpcSuccess<CliStatusResult> {
  const graphState = response.result.graphStatus
  return {
    id: response.id,
    ok: true,
    result: {
      target: {
        kind: 'environment',
        environment
      },
      app: projectRemoteAppStatus(response.result),
      runtime: {
        state: graphState === 'ready' ? 'ready' : 'graph_not_ready',
        reachable: true,
        connectionState: runtimeHostConnectionState({
          hasStatusEntry: true,
          status: response.result
        }),
        runtimeId: response.result.runtimeId,
        ...(response.result.appVersion ? { appVersion: response.result.appVersion } : {}),
        ...(response.result.remoteUpdateSupport
          ? { remoteUpdateSupport: response.result.remoteUpdateSupport }
          : {}),
        ...(response.result.capabilities ? { capabilities: response.result.capabilities } : {}),
        ...(response.result.degradations ? { degradations: response.result.degradations } : {})
      },
      graph: {
        state: graphState
      }
    },
    _meta: response._meta
  }
}

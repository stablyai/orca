import type { RemoteServerUpdaterSnapshot } from '../host-catalog/remote-server-update'
import type { UpdateStatus } from '../../updater/update-status-types'

/** Carries the host's coded status so each client can word it in its own language. */
export class RemoteServerUpdaterStatusError extends Error {
  constructor(readonly status: Extract<UpdateStatus, { state: 'error' }>) {
    super(status.message)
  }
}

/** Per-call ceiling for poll RPCs; each tick also clamps to the remaining budget. */
const POLL_RPC_TIMEOUT_MS = 15_000

type PollingTransport = {
  getUpdaterStatus: (
    environmentId: string,
    timeoutMs?: number
  ) => Promise<RemoteServerUpdaterSnapshot>
  now?: () => number
  wait: (milliseconds: number) => Promise<void>
}

type PollingTiming = {
  operationTimeoutMs: number
  pollIntervalMs: number
}

export async function pollRemoteServerUpdater(
  environmentId: string,
  transport: PollingTransport,
  timing: PollingTiming,
  accept: (snapshot: RemoteServerUpdaterSnapshot) => boolean,
  onSnapshot: (snapshot: RemoteServerUpdaterSnapshot) => void
): Promise<RemoteServerUpdaterSnapshot> {
  const now = transport.now ?? Date.now
  const deadline = now() + timing.operationTimeoutMs
  for (;;) {
    const remainingMs = deadline - now()
    if (remainingMs <= 0) {
      break
    }
    const snapshot = await transport.getUpdaterStatus(
      environmentId,
      Math.min(POLL_RPC_TIMEOUT_MS, remainingMs)
    )
    onSnapshot(snapshot)
    if (snapshot.status.state === 'error') {
      throw new RemoteServerUpdaterStatusError(snapshot.status)
    }
    if (accept(snapshot)) {
      return snapshot
    }
    const remainingAfterPoll = deadline - now()
    if (remainingAfterPoll <= 0) {
      break
    }
    const waitMs = Math.min(timing.pollIntervalMs, remainingAfterPoll)
    if (waitMs > 0) {
      await transport.wait(waitMs)
    }
  }
  throw new Error('remote_update_updater_timeout')
}

// Bounded backing-off refresh for unresolved `supported: null` paired-server capability probes.
import type { ExecutionHostId } from '../../execution-host/execution-host'

// Spans the 15s main-process probe timeout (1s -> 3s -> 7s -> 15s) and then stops.
export const UNRESOLVED_PROBE_RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000]

/** Live hosts that have no stored pairing snapshot yet or an incomplete snapshot and should be re-read. */
export function hostsNeedingPairingRefresh<HostKey extends string>(
  liveHosts: readonly HostKey[],
  getEntry: (hostKey: HostKey) => { complete: boolean } | undefined
): HostKey[] {
  return liveHosts.filter((hostId) => getEntry(hostId)?.complete !== true)
}

export type UnresolvedProbeRefresher = {
  sync(hosts: readonly ExecutionHostId[]): void
  dispose(): void
}

type ScheduleTimer = (run: () => void, delayMs: number) => () => void

const defaultScheduleTimer: ScheduleTimer = (run, delayMs) => {
  const id = globalThis.setTimeout(run, delayMs)
  return () => globalThis.clearTimeout(id)
}

export function createUnresolvedProbeRefresher(options: {
  onRefresh: (hosts: readonly ExecutionHostId[]) => Promise<void>
  delaysMs?: readonly number[]
  schedule?: ScheduleTimer
}): UnresolvedProbeRefresher {
  const delays = options.delaysMs ?? UNRESOLVED_PROBE_RETRY_DELAYS_MS
  const scheduleTimer = options.schedule ?? defaultScheduleTimer

  let disposed = false
  let activeKey = ''
  let activeHosts: readonly ExecutionHostId[] = []
  let attempts = 0
  let cancelScheduled: (() => void) | null = null
  let inFlight = false

  const clearScheduled = (): void => {
    cancelScheduled?.()
    cancelScheduled = null
  }

  const scheduleNext = (key: string): void => {
    if (disposed || cancelScheduled !== null || inFlight || key === '' || key !== activeKey) {
      return
    }
    const delayMs = delays[attempts]
    if (delayMs === undefined) {
      return
    }
    cancelScheduled = scheduleTimer(() => {
      cancelScheduled = null
      if (disposed || key !== activeKey) {
        return
      }
      const hosts = activeHosts
      attempts += 1
      inFlight = true
      new Promise<void>((resolve) => {
        resolve(options.onRefresh(hosts))
      })
        .catch(() => undefined)
        .finally(() => {
          inFlight = false
          if (!disposed && activeKey !== '') {
            scheduleNext(activeKey)
          }
        })
    }, delayMs)
  }

  return {
    sync(hosts) {
      if (disposed) {
        return
      }
      if (hosts.length === 0) {
        clearScheduled()
        activeKey = ''
        activeHosts = []
        attempts = 0
        return
      }
      const sorted = [...new Set(hosts)].sort()
      const nextKey = sorted.join('\n')
      if (nextKey === activeKey) {
        return
      }
      clearScheduled()
      activeKey = nextKey
      activeHosts = sorted
      attempts = 0
      scheduleNext(nextKey)
    },
    dispose() {
      disposed = true
      clearScheduled()
      activeKey = ''
      activeHosts = []
    }
  }
}

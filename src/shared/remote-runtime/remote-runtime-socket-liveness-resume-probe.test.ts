import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  REMOTE_RUNTIME_SOCKET_RESUME_PROBE_DEADLINE_MS,
  REMOTE_RUNTIME_SOCKET_RESUME_PROBE_RECENT_ACTIVITY_MS,
  startRemoteRuntimeSocketLiveness,
  type RemoteRuntimeSocketDeathCause
} from './remote-runtime-socket-liveness'

describe('startRemoteRuntimeSocketLiveness resume probe timer cleanup', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('clears the resume probe timer on inbound activity so a later probeNow is not suppressed', () => {
    let pings = 0
    const deaths: RemoteRuntimeSocketDeathCause[] = []
    const monitor = startRemoteRuntimeSocketLiveness({
      ping: () => {
        pings += 1
        return true
      },
      onDead: (cause) => deaths.push(cause),
      options: { pingIntervalMs: 10_000, livenessTimeoutMs: 25_000 }
    })

    // First wake probe succeeds quickly via pong.
    monitor.probeNow(REMOTE_RUNTIME_SOCKET_RESUME_PROBE_DEADLINE_MS)
    expect(pings).toBe(1)

    vi.advanceTimersByTime(50)
    monitor.notePong()

    // Within the recent-activity window, redundant probes are still suppressed.
    vi.advanceTimersByTime(REMOTE_RUNTIME_SOCKET_RESUME_PROBE_RECENT_ACTIVITY_MS - 100)
    monitor.probeNow(REMOTE_RUNTIME_SOCKET_RESUME_PROBE_DEADLINE_MS)
    expect(pings).toBe(1)

    // Once past the recent-activity window (but still before the first 8s deadline would have fired),
    // a follow-up network change must actually probe and declare wake_probe_timeout if silent.
    vi.advanceTimersByTime(200)
    monitor.probeNow(REMOTE_RUNTIME_SOCKET_RESUME_PROBE_DEADLINE_MS)
    expect(pings).toBe(2)

    // First leg (8s) re-pings, second leg (17s) declares wake_probe_timeout.
    vi.advanceTimersByTime(REMOTE_RUNTIME_SOCKET_RESUME_PROBE_DEADLINE_MS)
    expect(pings).toBe(3)
    expect(deaths).toEqual([])

    vi.advanceTimersByTime(17_000)
    expect(deaths).toEqual(['wake_probe_timeout'])

    monitor.stop()
  })

  it('still deduplicates concurrent probeNow calls while no inbound activity has arrived', () => {
    let pings = 0
    const monitor = startRemoteRuntimeSocketLiveness({
      ping: () => {
        pings += 1
        return true
      },
      onDead: () => {},
      options: { pingIntervalMs: 10_000, livenessTimeoutMs: 25_000 }
    })

    monitor.probeNow(REMOTE_RUNTIME_SOCKET_RESUME_PROBE_DEADLINE_MS)
    vi.advanceTimersByTime(4_000)
    monitor.probeNow(REMOTE_RUNTIME_SOCKET_RESUME_PROBE_DEADLINE_MS)
    expect(pings).toBe(1)

    monitor.stop()
  })
})

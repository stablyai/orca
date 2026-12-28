import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  REMOTE_RUNTIME_SOCKET_PING_INTERVAL_MS,
  startRemoteRuntimeSocketLiveness,
  type RemoteRuntimeSocketDeathCause
} from './remote-runtime-socket-liveness'

describe('startRemoteRuntimeSocketLiveness', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not arm keepalive timeout when ping returns false and pings once the socket opens', () => {
    let clock = 0
    let open = false
    let sentPings = 0
    const dead: RemoteRuntimeSocketDeathCause[] = []
    const monitor = startRemoteRuntimeSocketLiveness({
      ping: () => {
        if (!open) {
          return false
        }
        sentPings += 1
        return true
      },
      onDead: (cause) => dead.push(cause),
      now: () => clock
    })

    for (let i = 0; i < 4; i += 1) {
      clock += REMOTE_RUNTIME_SOCKET_PING_INTERVAL_MS
      vi.advanceTimersByTime(REMOTE_RUNTIME_SOCKET_PING_INTERVAL_MS)
    }
    expect(dead).toEqual([])
    expect(sentPings).toBe(0)

    open = true
    clock += REMOTE_RUNTIME_SOCKET_PING_INTERVAL_MS
    vi.advanceTimersByTime(REMOTE_RUNTIME_SOCKET_PING_INTERVAL_MS)
    expect(sentPings).toBe(1)
    expect(dead).toEqual([])

    for (let i = 0; i < 3; i += 1) {
      clock += REMOTE_RUNTIME_SOCKET_PING_INTERVAL_MS
      vi.advanceTimersByTime(REMOTE_RUNTIME_SOCKET_PING_INTERVAL_MS)
    }
    expect(dead).toEqual(['keepalive_timeout'])
    monitor.stop()
  })

  it('does not arm keepalive timeout after a sleep stall when ping returns false', () => {
    let clock = 0
    let open = false
    let sentPings = 0
    const dead: RemoteRuntimeSocketDeathCause[] = []
    const monitor = startRemoteRuntimeSocketLiveness({
      ping: () => {
        if (!open) {
          return false
        }
        sentPings += 1
        return true
      },
      onDead: (cause) => dead.push(cause),
      now: () => clock
    })

    clock += 60_000
    vi.advanceTimersByTime(REMOTE_RUNTIME_SOCKET_PING_INTERVAL_MS)
    expect(sentPings).toBe(0)

    for (let i = 0; i < 3; i += 1) {
      clock += REMOTE_RUNTIME_SOCKET_PING_INTERVAL_MS
      vi.advanceTimersByTime(REMOTE_RUNTIME_SOCKET_PING_INTERVAL_MS)
    }
    expect(dead).toEqual([])

    open = true
    clock += REMOTE_RUNTIME_SOCKET_PING_INTERVAL_MS
    vi.advanceTimersByTime(REMOTE_RUNTIME_SOCKET_PING_INTERVAL_MS)
    expect(sentPings).toBe(1)
    monitor.stop()
  })

  it('records RTT on pong and fires keepalive_timeout when an open socket goes silent', () => {
    let clock = 0
    let sentPings = 0
    const dead: RemoteRuntimeSocketDeathCause[] = []
    const rtts: number[] = []
    const monitor = startRemoteRuntimeSocketLiveness({
      ping: () => {
        sentPings += 1
        return true
      },
      onDead: (cause) => dead.push(cause),
      onRoundTrip: (rttMs) => rtts.push(rttMs),
      now: () => clock
    })

    clock += REMOTE_RUNTIME_SOCKET_PING_INTERVAL_MS
    vi.advanceTimersByTime(REMOTE_RUNTIME_SOCKET_PING_INTERVAL_MS)
    expect(sentPings).toBe(1)

    clock += 42
    monitor.notePong()
    expect(rtts).toEqual([42])
    expect(dead).toEqual([])

    for (let i = 0; i < 4; i += 1) {
      clock += REMOTE_RUNTIME_SOCKET_PING_INTERVAL_MS
      vi.advanceTimersByTime(REMOTE_RUNTIME_SOCKET_PING_INTERVAL_MS)
    }
    expect(dead).toEqual(['keepalive_timeout'])
    monitor.stop()
  })

  it('still arms keepalive_timeout when ping throws during teardown', () => {
    let clock = 0
    const dead: RemoteRuntimeSocketDeathCause[] = []
    const monitor = startRemoteRuntimeSocketLiveness({
      ping: () => {
        throw new Error('socket closing')
      },
      onDead: (cause) => dead.push(cause),
      now: () => clock
    })

    for (let i = 0; i < 4; i += 1) {
      clock += REMOTE_RUNTIME_SOCKET_PING_INTERVAL_MS
      vi.advanceTimersByTime(REMOTE_RUNTIME_SOCKET_PING_INTERVAL_MS)
    }
    expect(dead).toEqual(['keepalive_timeout'])
    monitor.stop()
  })
})

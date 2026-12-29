import { afterEach, expect, it, vi } from 'vitest'
import {
  probeAllRemoteRuntimeSocketsNow,
  REMOTE_RUNTIME_HOST_REAP_SILENCE_MS,
  startRemoteRuntimeSocketLiveness,
  type RemoteRuntimeSocketDeathCause
} from './remote-runtime-socket-liveness'

const START = 1_000_000

afterEach(() => vi.useRealTimers())

function monitor() {
  const deaths: RemoteRuntimeSocketDeathCause[] = []
  const ping = vi.fn(() => true)
  const liveness = startRemoteRuntimeSocketLiveness({ ping, onDead: (cause) => deaths.push(cause) })
  return { deaths, ping, liveness }
}

// A suspended machine runs no timers while the wall clock moves on.
function sleepFor(ms: number): void {
  vi.setSystemTime(Date.now() + ms)
}

it('declares a socket dead at once when the OS resumes after the host reaped it', () => {
  vi.useFakeTimers({ now: START })
  const { deaths, liveness } = monitor()
  liveness.noteActivity()
  sleepFor(5 * 60_000)

  probeAllRemoteRuntimeSocketsNow()

  expect(deaths).toEqual(['silent_past_host_reap'])
})

it('re-pings rather than drops a socket when the clock steps forward between ticks', () => {
  vi.useFakeTimers({ now: START })
  const { deaths, ping, liveness } = monitor()
  liveness.noteActivity()
  vi.setSystemTime(Date.now() + REMOTE_RUNTIME_HOST_REAP_SILENCE_MS)

  vi.advanceTimersByTime(10_000)
  liveness.notePong()
  vi.advanceTimersByTime(30_000)

  expect(ping).toHaveBeenCalled()
  expect(deaths).toEqual([])
  liveness.stop()
})

it('probes rather than drops a socket after a suspend the host still tolerates', () => {
  vi.useFakeTimers({ now: START })
  const { deaths, ping, liveness } = monitor()
  liveness.noteActivity()
  sleepFor(30_000)

  probeAllRemoteRuntimeSocketsNow()
  liveness.notePong()
  vi.advanceTimersByTime(20_000)

  expect(ping).toHaveBeenCalled()
  expect(deaths).toEqual([])
  liveness.stop()
})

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

it('declares it dead on the first late keepalive tick when no resume event arrives', () => {
  vi.useFakeTimers({ now: START })
  const { deaths, liveness } = monitor()
  liveness.noteActivity()
  sleepFor(REMOTE_RUNTIME_HOST_REAP_SILENCE_MS)

  vi.advanceTimersByTime(10_000)

  expect(deaths).toEqual(['silent_past_host_reap'])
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

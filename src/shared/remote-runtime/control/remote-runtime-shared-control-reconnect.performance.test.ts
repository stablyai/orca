// Perf contract for #58440: callers waiting for ready must not redial a host that refuses every socket.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RemoteRuntimeSharedControlConnection } from './remote-runtime-shared-control-connection'
import { SharedControlReconnectScheduler } from './remote-runtime-shared-control-reconnect'
import { SharedControlSocketGeneration } from './remote-runtime-shared-control-socket-generation'
import { closeSharedControlAfterError } from './remote-runtime-shared-control-refusal'
import { waitForSharedControlReadyWithTimeout } from './remote-runtime-shared-control-ready'
import type {
  AuthenticatedRuntimeChannelEvents,
  AuthenticatedRuntimeChannelOpener
} from './remote-runtime-authenticated-channel'
import { remoteRuntimeUnavailableError } from '../requests/remote-runtime-request-frames'
import { RemoteRuntimeClientError } from '../remote-runtime-client-error'
import type {
  RemoteRuntimeSharedControlConnectionOptions,
  SharedControlReadyWaiter
} from './remote-runtime-shared-control-types'

const pairing = {
  endpoint: 'ws://127.0.0.1:9',
  hostPublicKeyB64: 'k',
  credential: { kind: 'token' as const, deviceToken: 't' }
}
const LADDER_GAPS = [504, 1004, 2004, 4004, 8004, 15_004]

beforeEach(() => {
  vi.useFakeTimers()
  // No jitter: the ladder's exact floors.
  vi.spyOn(Math, 'random').mockReturnValue(0)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** A host whose socket opens and then, 4 ms later, either readies or is closed 4001 (as on the hub). */
function refusingHost() {
  const dials: number[] = []
  let live: { events: AuthenticatedRuntimeChannelEvents; end: () => void } | null = null
  const host = {
    refuse: false,
    terminal: false,
    dials,
    /** The ready socket drops; with refuse set, every later one is refused. */
    drop: (): number => {
      live?.end()
      return performance.now()
    }
  }
  const opener: AuthenticatedRuntimeChannelOpener = (events) => {
    dials.push(performance.now())
    let state: 'connecting' | 'open' | 'closed' = 'connecting'
    const end = (): void => {
      if (state !== 'closed') {
        state = 'closed'
        events.onClosed(remoteRuntimeUnavailableError('closed 4001'), 'socket_close', {
          code: 4001,
          reason: 'Unauthorized'
        })
      }
    }
    const terminalEnd = (): void => {
      if (state !== 'closed') {
        state = 'closed'
        events.onClosed(
          new RemoteRuntimeClientError('relay_one_link_off', 'Relay one-link is off'),
          'socket_error'
        )
      }
    }
    setTimeout(() => {
      if (state === 'closed') {
        return
      }
      state = 'open'
      events.onTransportOpen()
      events.onAuthenticating()
      if (host.terminal) {
        terminalEnd()
        return
      }
      if (host.refuse) {
        end()
        return
      }
      live = { events, end }
      events.onAuthenticated()
    }, 4)
    const close = (): void => void (state = 'closed')
    return {
      ok: true,
      channel: {
        state: () => state,
        sendText: () => state === 'open',
        sendBinary: () => false,
        close
      }
    }
  }
  return { host, opener }
}

/** Streams and probes asking again the moment each wait ends, as a client's many owners do. */
async function connectUnderDemand(
  opener: AuthenticatedRuntimeChannelOpener,
  dials: number[],
  options: Pick<RemoteRuntimeSharedControlConnectionOptions, 'prepareSleepCheck'> = {}
) {
  const connection = new RemoteRuntimeSharedControlConnection(pairing, {
    ...options,
    environmentId: 'env-refusing',
    binaryChannels: false,
    openChannel: () => opener
  })
  const callbacks = { onResponse: () => {}, onError: () => {} }
  const subscribed = connection.subscribe('session.watch', {}, 1_000, callbacks)
  await vi.advanceTimersByTimeAsync(10)
  await subscribed
  const ask = (): void => {
    // Bounded so a regression fails on its gaps instead of spinning.
    if (dials.length < 1_000) {
      void connection.request('session.ping', {}, 1_000).then(ask, ask)
    }
  }
  ask()
  return connection
}

/** Preparing a dial awaits 5 ms, as the sleep check reading the VM store does. */
function slowSleepCheck(delayMs = 5): Promise<() => boolean> {
  // ast-grep-ignore: test-no-real-time-wait -- the fake clock runs this preparation
  return new Promise((resolve) => setTimeout(() => resolve(() => false), delayMs))
}

const gapsSince = (dials: number[], from: number): number[] =>
  dials.slice(from + 1).map((at, index) => at - dials[from + index])

it('under constant demand, a refusing host is redialed on the ladder, then the circuit, never at once', async () => {
  const { host, opener } = refusingHost()
  const start = performance.now()
  const connection = await connectUnderDemand(opener, host.dials)
  // A new connection dials on its first demand at once.
  expect(host.dials).toEqual([start])

  host.refuse = true
  const droppedAt = host.drop()
  await vi.advanceTimersByTimeAsync(2_500_000)

  expect(host.dials[1] - droppedAt).toBe(250)
  // 4 ms of refused socket, then each failure's backoff: the ladder, its 30 s cap, and from the
  // 60th failure in a row the circuit's 5 minutes.
  expect(gapsSince(host.dials, 1)).toEqual([
    ...LADDER_GAPS,
    ...Array<number>(52).fill(30_004),
    300_004,
    300_004,
    300_004
  ])
  expect(connection.getDiagnostics().reconnectAttempt).toBe(63)
  connection.close()
})

it('a stable ready closes the circuit, wake evidence restarts the ladder, and close ends the retries', async () => {
  const { host, opener } = refusingHost()
  const connection = await connectUnderDemand(opener, host.dials)
  host.refuse = true
  host.drop()
  await vi.advanceTimersByTimeAsync(1_900_000)
  // The circuit is open: the 60th dial since the drop waits 5 minutes.
  expect(gapsSince(host.dials, host.dials.length - 2)).toEqual([300_004])

  host.refuse = false
  await vi.advanceTimersByTimeAsync(300_004 + 30_000)
  expect(connection.getDiagnostics()).toMatchObject({ state: 'ready', reconnectAttempt: 0 })
  host.refuse = true
  const dropped = host.drop()
  const before = host.dials.length
  await vi.advanceTimersByTimeAsync(1_500)
  expect(host.dials.slice(before).map((at) => at - dropped)).toEqual([250, 754])

  // Wake evidence dials the armed retry at once and restarts the ladder.
  expect(connection.retryNow()).toBe(true)
  const woke = performance.now()
  await vi.advanceTimersByTimeAsync(300)
  expect(host.dials.slice(-2).map((at) => at - woke)).toEqual([0, 254])

  // An explicit refresh still dials over an armed retry.
  connection.reconnectNow()
  await vi.advanceTimersByTimeAsync(0)
  expect(host.dials.at(-1)).toBe(performance.now())

  const dials = host.dials.length
  connection.close()
  await vi.advanceTimersByTimeAsync(600_000)
  expect(host.dials).toHaveLength(dials)
})

it('a wall clock stepped back during the hold check still redials on the ladder', async () => {
  const { host, opener } = refusingHost()
  const connection = await connectUnderDemand(opener, host.dials, {
    // Every hold check awaits while the wall clock steps back an hour (an NTP or manual fix).
    prepareSleepCheck: async () => {
      vi.setSystemTime(Date.now() - 3_600_000)
      return () => false
    }
  })
  host.refuse = true
  const droppedAt = host.drop()
  await vi.advanceTimersByTimeAsync(2_000)
  expect(host.dials.slice(1).map((at) => at - droppedAt)).toEqual([250, 754, 1758])
  connection.close()
})

it('a dial a subscriber starts from inside its socket’s close owns recovery: no stale retry replaces it', async () => {
  const { host, opener } = refusingHost()
  let askAgain = (): void => {}
  const connection = new RemoteRuntimeSharedControlConnection(pairing, {
    environmentId: 'env-reentrant',
    binaryChannels: false,
    openChannel: () => opener,
    prepareSleepCheck: slowSleepCheck
  })
  const subscribed = connection.subscribe('session.watch', {}, 1_000, {
    onResponse: () => {},
    onError: () => askAgain()
  })
  await vi.advanceTimersByTimeAsync(20)
  await subscribed
  // The owner asks again from its onError, before the connection schedules its own retry.
  askAgain = () => {
    askAgain = () => {}
    void connection.request('session.ping', {}, 1_000).catch(() => {})
  }
  const droppedAt = host.drop()
  // Another caller asks while that dial still prepares.
  void connection.request('session.ping', {}, 1_000).catch(() => {})
  await vi.advanceTimersByTimeAsync(60_000)

  expect(host.dials.slice(1).map((at) => at - droppedAt)).toEqual([5])
  expect(connection.getDiagnostics().state).toBe('ready')
  connection.close()
})

it('a caller waiting on the armed retry still dials after the host verifies without shared control', async () => {
  const { host, opener } = refusingHost()
  host.refuse = true
  const connection = new RemoteRuntimeSharedControlConnection(pairing, {
    environmentId: 'env-paused',
    binaryChannels: false,
    openChannel: () => opener
  })
  void connection.request('session.ping', {}, 1_000).catch(() => {})
  await vi.advanceTimersByTimeAsync(10)
  host.refuse = false
  const waiting = connection.request('session.ping', {}, 1_000).catch(() => {})
  // The status check finds the host without the capability and stands the retry down.
  connection.pauseStandingRetry()
  await vi.advanceTimersByTimeAsync(1_000)
  await waiting

  expect(host.dials.map((at) => at - host.dials[0])).toEqual([0, 254])
  expect(connection.getDiagnostics().state).toBe('ready')
  connection.close()
})

it('a subscriber redialing from every onError still counts each failure, and the 60th holds its redials to the circuit', async () => {
  const { host, opener } = refusingHost()
  const attemptAtClose: number[] = []
  let redial = (): void => {}
  const connection = new RemoteRuntimeSharedControlConnection(pairing, {
    environmentId: 'env-redialing',
    binaryChannels: false,
    openChannel: () => opener,
    prepareSleepCheck: slowSleepCheck,
    onSocketClosed: (record) => attemptAtClose.push(record.reconnectAttempt)
  })
  const subscribed = connection.subscribe('session.watch', {}, 1_000, {
    onResponse: () => {},
    onError: () => redial()
  })
  await vi.advanceTimersByTimeAsync(20)
  await subscribed
  redial = () => {
    // Bounded so a regression fails on its gaps instead of spinning.
    if (host.dials.length < 200) {
      void connection.request('session.ping', {}, 1_000).catch(() => {})
    }
  }
  const circuitWarnings = () =>
    vi
      .mocked(console.warn)
      .mock.calls.filter(
        ([message]) => message === '[remote-runtime.shared-control] reconnect circuit open'
      )
  host.refuse = true
  const droppedAt = host.drop()
  await vi.advanceTimersByTimeAsync(1_000)

  // Each onError dialed again at once (5 ms to prepare, 4 ms to be refused), 60 times, and every
  // failure counted although its dial had already started.
  expect(host.dials[1] - droppedAt).toBe(5)
  expect(gapsSince(host.dials, 1)).toEqual(Array<number>(59).fill(9))
  expect(attemptAtClose).toEqual(Array.from({ length: 61 }, (_, attempt) => attempt))
  expect(circuitWarnings()).toHaveLength(1)

  // The open circuit holds the next redials 5 minutes past each failure; the second is accepted.
  await vi.advanceTimersByTimeAsync(300_000)
  host.refuse = false
  // A caller asks while that dial prepares: the retry it arms must not outlive the ready socket.
  const acceptedDialOpens = host.dials.at(-1)! + 4 + 300_000
  await vi.advanceTimersByTimeAsync(acceptedDialOpens + 1 - performance.now())
  void connection.request('session.ping', {}, 1_000).catch(() => {})
  await vi.advanceTimersByTimeAsync(600_000)

  expect(gapsSince(host.dials, 60)).toEqual([300_009, 300_009])
  expect(circuitWarnings()).toHaveLength(1)
  // Ready and stable for 30 s, it closed the circuit.
  expect(connection.getDiagnostics()).toMatchObject({ state: 'ready', reconnectAttempt: 0 })
  connection.close()
})

it('a terminal Relay refusal ends an open circuit so the next call opens at once', async () => {
  const { host, opener } = refusingHost()
  const closedAttempts: number[] = []
  const earlyCloseErrors: unknown[] = []
  let earlyCloseRequest = false
  const connection = new RemoteRuntimeSharedControlConnection(pairing, {
    environmentId: 'env-terminal-refusal',
    binaryChannels: false,
    openChannel: () => opener,
    onSocketClosed: (record) => {
      closedAttempts.push(record.reconnectAttempt)
      if (host.terminal && !earlyCloseRequest) {
        earlyCloseRequest = true
        void connection.request('session.ping', {}, 1_000).catch((error: unknown) => {
          earlyCloseErrors.push(error)
        })
      }
    }
  })
  let redialOnTerminal = true
  const subscribed = connection.subscribe('session.watch', {}, 1_000, {
    onResponse: () => {},
    onError: () => {
      if (host.terminal && redialOnTerminal) {
        redialOnTerminal = false
        void connection.request('session.ping', {}, 1_000).catch(() => {})
      }
    }
  })
  await vi.advanceTimersByTimeAsync(20)
  await subscribed
  host.refuse = true
  host.drop()
  await vi.advanceTimersByTimeAsync(2_500_000)
  expect(connection.getDiagnostics().reconnectAttempt).toBeGreaterThanOrEqual(60)

  host.terminal = true
  const beforeTerminal = host.dials.length
  await vi.advanceTimersByTimeAsync(300_004)
  await vi.advanceTimersByTimeAsync(0)
  expect(earlyCloseErrors).toHaveLength(1)
  expect(earlyCloseErrors[0]).toMatchObject({ code: 'relay_one_link_off' })
  expect(closedAttempts).toContain(60)
  // Reset precedes onError, so its synchronous request opens instead of stranding its waiter.
  expect(host.dials).toHaveLength(beforeTerminal + 2)
  expect(connection.getDiagnostics().reconnectAttempt).toBe(0)

  const nextCallAt = performance.now()
  void connection.request('session.ping', {}, 1_000).catch(() => {})
  await vi.advanceTimersByTimeAsync(0)
  expect(host.dials).toHaveLength(beforeTerminal + 3)
  expect(host.dials.at(-1)).toBe(nextCallAt)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(host.dials).toHaveLength(beforeTerminal + 3)
  connection.close()
})

it('demand honors the host retry deadline while the hold is still pending', async () => {
  const { host, opener } = refusingHost()
  let holdMs = 5
  let notBeforeMs = 0
  const connection = new RemoteRuntimeSharedControlConnection(pairing, {
    environmentId: 'env-slow-host-deadline',
    binaryChannels: false,
    openChannel: () => opener,
    prepareSleepCheck: () => slowSleepCheck(holdMs),
    retryNotBeforeMs: () => notBeforeMs
  })
  const subscribed = connection.subscribe('session.watch', {}, 1_000, {
    onResponse: () => {},
    onError: () => {}
  })
  await vi.advanceTimersByTimeAsync(20)
  await subscribed
  holdMs = 1_000
  notBeforeMs = 60_000
  host.refuse = true
  host.drop()
  const beforeDemand = host.dials.length
  void connection.request('session.ping', {}, 1_000).catch(() => {})

  await vi.advanceTimersByTimeAsync(500)
  expect(host.dials).toHaveLength(beforeDemand)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(host.dials).toHaveLength(beforeDemand)
  await vi.advanceTimersByTimeAsync(31_000)
  // The timer fired, but the new dial still spends one second in preparation.
  expect(host.dials).toHaveLength(beforeDemand)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(host.dials).toHaveLength(beforeDemand + 1)
  connection.close()
})

it('authentication recovery stop cancels an already-armed demand retry', async () => {
  const reconnect = new SharedControlReconnectScheduler()
  const open = vi.fn()
  reconnect.startBackoff(1)
  expect(reconnect.deferDemandOpen(open)).toBe(true)
  const generation = new SharedControlSocketGeneration()
  const readyWaiters: SharedControlReadyWaiter[] = []
  const waiting = waitForSharedControlReadyWithTimeout({
    readyWaiters,
    timeoutMs: 1_000,
    open: () => {}
  })
  const waitingRejection = expect(waiting).rejects.toMatchObject({ code: 'unauthorized' })

  closeSharedControlAfterError({
    refused: new RemoteRuntimeClientError('unauthorized', 'pairing rejected'),
    socketGeneration: generation.begin(),
    generation,
    onAuthenticationRejected: () => Promise.resolve('stop'),
    everReady: false,
    subscriptions: new Map(),
    closeSocket: () => {},
    markError: () => {},
    isClosed: () => true,
    readyWaiters,
    retry: (terminal) => {
      if (terminal) {
        reconnect.reset()
      }
    },
    publishDiagnostics: () => {}
  })

  await vi.advanceTimersByTimeAsync(0)
  await waitingRejection
  expect(reconnect.isScheduled).toBe(false)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(open).not.toHaveBeenCalled()
})

it.each(['stop', 'retry', null] as const)(
  'a superseded authentication %s leaves newer demand intact',
  async (outcome) => {
    const reconnect = new SharedControlReconnectScheduler()
    const open = vi.fn()
    reconnect.startBackoff(1)
    expect(reconnect.deferDemandOpen(open)).toBe(true)
    const generation = new SharedControlSocketGeneration()
    const readyWaiters: SharedControlReadyWaiter[] = []
    const waiting = waitForSharedControlReadyWithTimeout({
      readyWaiters,
      timeoutMs: 1_000,
      open: () => {}
    })
    const waitingSettled = waiting.catch(() => {})
    const recovery = Promise.withResolvers<'stop' | 'retry' | null>()
    const retry = vi.fn((terminal?: boolean) => {
      if (terminal) {
        reconnect.reset()
      }
    })

    closeSharedControlAfterError({
      refused: new RemoteRuntimeClientError('unauthorized', 'pairing rejected'),
      socketGeneration: generation.begin(),
      generation,
      onAuthenticationRejected: () => recovery.promise,
      everReady: false,
      subscriptions: new Map(),
      closeSocket: () => {},
      markError: () => {},
      isClosed: () => true,
      readyWaiters,
      retry,
      publishDiagnostics: () => {}
    })

    generation.begin() // A newer socket owns everything created after this point.
    recovery.resolve(outcome)
    await vi.advanceTimersByTimeAsync(0)
    expect(retry).not.toHaveBeenCalled()
    expect(readyWaiters).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_000)
    await waitingSettled
  }
)

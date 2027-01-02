import { afterEach, expect, it, vi } from 'vitest'
import {
  runtimeEnvironmentStatusFromSnapshot,
  runtimeHostStatusFailure,
  type RuntimeHostStatusResponse,
  type RuntimeHostStatusSnapshot
} from './runtime-host-status'
import { RuntimeHostStatusOwner } from './runtime-host-status-owner'
import { buildExecutionHostRegistry } from '../../execution-host/execution-host-registry'

afterEach(() => {
  vi.useRealTimers()
})

it('checks a WSL host again once it is ready, though a check from before it listened still hangs', async () => {
  const checks: {
    signal: AbortSignal
    answer: (response: RuntimeHostStatusResponse) => void
  }[] = []
  const owner = new RuntimeHostStatusOwner({
    environmentId: 'wsl-host',
    pairingRevision: 1,
    request: (signal) =>
      new Promise((answer) => {
        checks.push({ signal, answer })
      }),
    verified: () => true,
    publish: () => {}
  })
  owner.activate()
  const earlyReader = owner.refresh()
  expect(checks).toHaveLength(1)

  const ready = owner.refresh({ reconnect: 'wsl' })
  // Repeated ready reports must not keep restarting the new check.
  const readyAgain = owner.refresh({ reconnect: 'wsl' })
  expect(checks.map((check) => check.signal.aborted)).toEqual([true, false])

  // The dropped check's late failure must not become the answer.
  checks[0].answer(runtimeHostStatusFailure('remote_runtime_unavailable', 'timed out'))
  await Promise.resolve()
  expect(owner.read().verification).toBe('checking')

  const refused = runtimeHostStatusFailure('unauthorized', 'answer of the running server')
  checks[1].answer(refused)
  expect(await Promise.all([earlyReader, ready, readyAgain])).toEqual([refused, refused, refused])
  owner.dispose()
})

it('keeps an already-offline host disconnected during background backoff retries while still showing checking on explicit force/reconnect and recovering on answer', async () => {
  vi.useFakeTimers()
  const checks: {
    signal: AbortSignal
    answer: (response: RuntimeHostStatusResponse) => void
  }[] = []
  const published: RuntimeHostStatusSnapshot[] = []
  const healthOf = (snapshot: RuntimeHostStatusSnapshot) =>
    buildExecutionHostRegistry({
      repos: [],
      settings: null,
      runtimeEnvironments: [{ id: 'offline-host', name: 'Offline Host' }],
      runtimeStatusByEnvironmentId: new Map([
        ['offline-host', runtimeEnvironmentStatusFromSnapshot(snapshot)]
      ])
    }).find((host) => host.id === 'runtime:offline-host')?.health

  const owner = new RuntimeHostStatusOwner({
    environmentId: 'offline-host',
    pairingRevision: 1,
    request: (signal) =>
      new Promise((answer) => {
        checks.push({ signal, answer })
      }),
    verified: () => false,
    publish: (snapshot) => {
      published.push(snapshot)
    }
  })

  // Initial startup probe shows connecting until the first failure lands.
  owner.activate()
  expect(owner.read().verification).toBe('checking')
  expect(healthOf(owner.read())).toBe('connecting')

  checks[0].answer(runtimeHostStatusFailure('remote_runtime_unavailable', 'unreachable'))
  await Promise.resolve()
  expect(owner.read().verification).toBe('unavailable')
  expect(healthOf(owner.read())).toBe('disconnected')

  // Automatic backoff retry must probe quietly without flapping back to checking/connecting.
  published.length = 0
  await vi.advanceTimersByTimeAsync(3_000)
  expect(checks).toHaveLength(2)
  expect(owner.read().verification).toBe('unavailable')
  expect(healthOf(owner.read())).toBe('disconnected')
  expect(published).toHaveLength(0)

  checks[1].answer(runtimeHostStatusFailure('remote_runtime_unavailable', 'still unreachable'))
  await Promise.resolve()
  expect(owner.read().verification).toBe('unavailable')
  expect(healthOf(owner.read())).toBe('disconnected')

  // Passive background refresh after cooldown also stays quiet.
  published.length = 0
  await vi.advanceTimersByTimeAsync(6_000)
  expect(checks).toHaveLength(3)
  expect(owner.read().verification).toBe('unavailable')
  expect(healthOf(owner.read())).toBe('disconnected')
  expect(published).toHaveLength(0)

  checks[2].answer(runtimeHostStatusFailure('remote_runtime_unavailable', 'still unreachable'))
  await Promise.resolve()

  // Explicit user-triggered refresh (`force: true`) still reports checking while probing.
  const forced = owner.refresh({ force: true })
  expect(checks).toHaveLength(4)
  expect(owner.read().verification).toBe('checking')
  expect(healthOf(owner.read())).toBe('connecting')

  checks[3].answer(runtimeHostStatusFailure('remote_runtime_unavailable', 'still unreachable'))
  await forced
  expect(owner.read().verification).toBe('unavailable')

  // A quiet background retry that succeeds still recovers immediately to verified/available.
  await vi.advanceTimersByTimeAsync(30_000)
  expect(checks).toHaveLength(5)
  expect(owner.read().verification).toBe('unavailable')
  checks[4].answer({
    id: 'status.get',
    ok: true,
    result: {
      appVersion: '1.4.329',
      capabilities: [],
      hostPlatform: 'darwin',
      runtimeProtocolVersion: 3
    } as never,
    _meta: { runtimeId: 'rt-1' }
  })
  await Promise.resolve()
  expect(owner.read().verification).toBe('verified')
  expect(healthOf(owner.read())).toBe('available')

  owner.dispose()
})

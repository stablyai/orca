import { afterEach, expect, it, vi } from 'vitest'
import {
  runtimeHostStatusFailure,
  type RuntimeHostStatusResponse,
  type RuntimeHostStatusSnapshot
} from './runtime-host-status'
import { RuntimeHostStatusOwner } from './runtime-host-status-owner'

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

it('keeps an offline host unavailable while it retries, until someone asks or it connects', async () => {
  vi.useFakeTimers()
  const answers: ((response: RuntimeHostStatusResponse) => void)[] = []
  const published: RuntimeHostStatusSnapshot['verification'][] = []
  const owner = new RuntimeHostStatusOwner({
    environmentId: 'offline-host',
    pairingRevision: 1,
    request: () => new Promise((answer) => answers.push(answer)),
    verified: () => false,
    publish: (snapshot) => published.push(snapshot.verification)
  })
  const fail = async (): Promise<void> => {
    answers.at(-1)?.(runtimeHostStatusFailure('remote_runtime_unavailable', 'unreachable'))
    await vi.advanceTimersByTimeAsync(0)
  }

  owner.activate()
  await fail()
  expect(published).toEqual(['checking', 'unavailable'])

  await vi.advanceTimersByTimeAsync(3_000)
  expect(answers).toHaveLength(2)
  expect(published).toEqual(['checking', 'unavailable'])

  // Joins the retry already in flight.
  void owner.refresh({ force: true })
  expect(answers).toHaveLength(2)
  expect(owner.read().verification).toBe('checking')
  await fail()
  expect(owner.read().verification).toBe('unavailable')

  await vi.advanceTimersByTimeAsync(6_000)
  expect(answers).toHaveLength(3)
  expect(owner.read().verification).toBe('unavailable')
  owner.connectionChanged('ready')
  expect(answers).toHaveLength(4)
  expect(owner.read().verification).toBe('checking')
  owner.dispose()
})

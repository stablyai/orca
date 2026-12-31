import { expect, it } from 'vitest'
import { runtimeHostStatusFailure, type RuntimeHostStatusResponse } from './runtime-host-status'
import { RuntimeHostStatusOwner } from './runtime-host-status-owner'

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

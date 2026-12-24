import { expect, it } from 'vitest'
import { runtimeHostStatusFailure, type RuntimeHostStatusResponse } from './runtime-host-status'
import { RuntimeHostStatusOwner } from './runtime-host-status-owner'

it.each([
  { action: 'WSL reconnect', options: { reconnect: 'wsl' }, code: 'remote_runtime_unavailable' },
  { action: 'direct send', options: { force: 'send' }, code: 'runtime_unavailable' }
] as const)(
  'preserves the original status result on a shared $action check',
  async ({ options, code }) => {
    const pending = Promise.withResolvers<RuntimeHostStatusResponse>()
    const ready: RuntimeHostStatusResponse = {
      id: 'status.get',
      ok: true,
      result: {
        runtimeId: 'ubuntu',
        graphStatus: 'ready',
        rendererGraphEpoch: 0,
        authoritativeWindowId: null,
        liveTabCount: 0,
        liveLeafCount: 0
      },
      _meta: { runtimeId: 'ubuntu' }
    }
    let first = true
    const owner = new RuntimeHostStatusOwner({
      environmentId: 'wsl:ubuntu',
      pairingRevision: 1,
      persistent: true,
      request: () => {
        if (!first) {
          return Promise.resolve(ready)
        }
        first = false
        return pending.promise
      },
      verified: () => true,
      publish: () => {}
    })
    owner.connectionChanged('disconnected')
    const existing = owner.refresh()
    const recheck = owner.refresh(options)
    const sequence = owner.read().sequence
    const failure = runtimeHostStatusFailure(code, 'Bridge closed')
    pending.resolve(failure)
    expect(await existing).toEqual('force' in options ? failure : ready)
    expect(await recheck).toEqual(ready)
    expect(owner.read().sequence).toBe(sequence + 1)
    owner.dispose()
  }
)

it('publishes that a host is unanswered, and withdraws it on the next answer', () => {
  let unanswered = true
  const owner = new RuntimeHostStatusOwner({
    environmentId: 'wsl:ubuntu',
    pairingRevision: 1,
    request: () => new Promise(() => {}),
    verified: () => true,
    publish: () => {},
    isUnanswered: () => unanswered
  })
  owner.connectionChanged('disconnected')
  expect(owner.read().unanswered).toBe(true)
  unanswered = false
  owner.connectionChanged('connecting')
  expect(owner.read()).not.toHaveProperty('unanswered')
  owner.dispose()
})

it('never calls a host unanswered while its connection is ready, though status checks hang', () => {
  const owner = new RuntimeHostStatusOwner({
    environmentId: 'wsl:ubuntu',
    pairingRevision: 1,
    request: () => new Promise(() => {}),
    verified: () => true,
    publish: () => {},
    isUnanswered: () => true
  })
  owner.connectionChanged('ready')
  expect(owner.read()).not.toHaveProperty('unanswered')
  owner.connectionChanged('disconnected')
  expect(owner.read().unanswered).toBe(true)
  owner.dispose()
})

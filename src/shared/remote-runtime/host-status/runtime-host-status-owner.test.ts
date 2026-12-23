import { expect, it } from 'vitest'
import { runtimeHostStatusFailure, type RuntimeHostStatusResponse } from './runtime-host-status'
import { RuntimeHostStatusOwner } from './runtime-host-status-owner'

it.each([
  { action: 'WSL reconnect', options: { reconnect: 'wsl' }, code: 'remote_runtime_unavailable' },
  { action: 'direct send', options: { force: 'send' }, code: 'runtime_unavailable' }
] as const)('shares one fresh answer on $action', async ({ options, code }) => {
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
  pending.resolve(runtimeHostStatusFailure(code, 'Bridge closed'))
  expect(await Promise.all([existing, recheck])).toEqual([ready, ready])
  expect(owner.read().sequence).toBe(sequence + 1)
  owner.dispose()
})

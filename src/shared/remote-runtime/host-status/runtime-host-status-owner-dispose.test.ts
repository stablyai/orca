import { describe, expect, it } from 'vitest'
import { RuntimeHostStatusOwner } from './runtime-host-status-owner'

describe('disposing a status owner', () => {
  it('finishes on a second dispose when a status listener threw during the first', async () => {
    let failPublish = false
    const owner = new RuntimeHostStatusOwner({
      environmentId: 'server',
      pairingRevision: 1,
      request: () => new Promise(() => {}),
      verified: () => true,
      publish: () => {
        if (failPublish) {
          failPublish = false
          throw new Error('listener failed')
        }
      }
    })
    const waiting = owner.refresh({ timeoutMs: 60_000 })
    failPublish = true

    expect(() => owner.dispose()).toThrow('listener failed')
    owner.dispose()

    await expect(waiting).resolves.toMatchObject({ ok: false })
  })
})

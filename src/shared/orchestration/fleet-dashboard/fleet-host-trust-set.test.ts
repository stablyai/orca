import { describe, expect, it } from 'vitest'
import { setFleetHostTrust } from './fleet-host-trust-set'

type Target = { kind: 'environment'; environmentId: string }
const REMOTE: Target = { kind: 'environment', environmentId: 'remote-coordinator' }

describe('setFleetHostTrust', () => {
  it('asks the coordinator that lists the host and holds only when the answer carries the tier', async () => {
    const calls: unknown[][] = []
    const outcome = await setFleetHostTrust(
      async (target: Target, method, params) => {
        calls.push([target, method, params])
        return { environmentId: 'worker-1', settings: { trust: 'restricted' } }
      },
      REMOTE,
      'worker-1',
      'restricted'
    )
    expect(calls).toEqual([
      [REMOTE, 'orchestration.hostSet', { host: 'worker-1', trust: 'restricted' }]
    ])
    expect(outcome).toEqual({ kind: 'set' })
  })

  it('surfaces a refusal and an answer that kept another tier', async () => {
    const refused = await setFleetHostTrust(
      async () => {
        throw new Error('Raising trust is done by a person')
      },
      REMOTE,
      'worker-1',
      'restricted'
    )
    expect(refused).toEqual({ kind: 'refused', reason: 'Raising trust is done by a person' })
    const kept = await setFleetHostTrust(
      async () => ({ settings: { trust: 'none' } }),
      REMOTE,
      'worker-1',
      'restricted'
    )
    expect(kept).toEqual({ kind: 'kept', trust: 'none' })
    const silent = await setFleetHostTrust(async () => undefined, REMOTE, 'worker-1', 'owner')
    expect(silent).toEqual({ kind: 'kept', trust: null })
  })
})

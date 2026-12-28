import { describe, expect, it } from 'vitest'
import { defaultHostSettings } from './host-registry-contract'
import { placeOnHosts, type PlacementCandidate } from './host-placement'
import type { HostFit } from './host-resource-fit'
import {
  addNeeds,
  DEFAULT_RESOURCE_POLICY,
  NO_COMMITMENTS,
  workNeeds,
  type HostResources
} from './host-resources-contract'

const GIB = 1024

function host(
  name: string,
  resources: HostResources,
  fit: Partial<HostFit> = {},
  maxWorkers: number | null = 100
): PlacementCandidate {
  return {
    ...defaultHostSettings(name),
    trust: 'restricted' as const,
    maxWorkers,
    environmentId: name,
    name,
    facts: null,
    leaseState: 'live',
    load: 0,
    identityChangedAt: null,
    probeError: null,
    logins: null,
    fit: {
      resources,
      reportedAt: null,
      policy: DEFAULT_RESOURCE_POLICY,
      commitments: NO_COMMITMENTS,
      unconfirmedStarts: 0,
      locality: 0,
      localityNote: null,
      costRank: 0,
      ...fit
    }
  }
}

const box = (ramAvailableMib: number): HostResources => ({
  ramTotalMib: 16 * GIB,
  ramAvailableMib,
  cpuCount: 8,
  load1: 0,
  diskFreeMib: 100 * GIB,
  pnpmStore: false
})

describe('resource fit', () => {
  it('never promises the same RAM twice, however the starts arrive', () => {
    // Starts keep coming before the host reports again: each placement must see the ones before it.
    let candidate = host('a', box(15 * GIB))
    const needs = workNeeds({ weight: 'heavy' })
    let placed = 0
    for (;;) {
      const verdict = placeOnHosts([candidate], {
        selector: { kind: 'any' },
        weight: 'heavy',
        needs
      })
      if (!verdict.ok) {
        expect(verdict.reason).toMatch(/host RAM/)
        break
      }
      placed += 1
      candidate = {
        ...candidate,
        load: candidate.load + 1,
        fit: { ...candidate.fit!, commitments: addNeeds(candidate.fit!.commitments, needs) }
      }
    }
    // 16 GiB less the 1.6 GiB reserve holds three 4 GiB starts, never four.
    expect(placed).toBe(3)
  })

  it('refuses what the host no longer has free even when its declared work would fit', () => {
    const busy = host('b', box(5 * GIB))
    const verdict = placeOnHosts([busy], {
      selector: { kind: 'any' },
      weight: 'heavy',
      needs: workNeeds({ weight: 'heavy', profile: 'typecheck' })
    })
    expect(verdict.ok).toBe(false)
  })

  it('ranks a host with the repo above an idler one, and fixed hosts above pool members', () => {
    const verdict = placeOnHosts(
      [
        host('idle-pod', box(15 * GIB), { costRank: 1 }),
        host('idle-fixed', box(15 * GIB)),
        host('repo-here', box(9 * GIB), { locality: 2, localityNote: 'has app checked out' })
      ],
      { selector: { kind: 'any' }, weight: 'heavy', needs: workNeeds({ weight: 'heavy' }) }
    )
    expect(verdict.ok && verdict.ordered.map((h) => h.name)).toEqual([
      'repo-here',
      'idle-fixed',
      'idle-pod'
    ])
  })
})

describe('placement with no worker limit', () => {
  it('refuses a start that would overload the CPUs, counting starts the load does not show yet', () => {
    const request = {
      selector: { kind: 'any' } as const,
      weight: 'heavy' as const,
      needs: workNeeds({ weight: 'heavy' })
    }
    const busy = { ...box(15 * GIB), load1: 7 }
    expect(placeOnHosts([host('a', busy, {}, null)], request).ok).toBe(true)
    const starting = host('a', busy, { commitments: addNeeds(NO_COMMITMENTS, request.needs) }, null)
    const verdict = placeOnHosts([starting], request)
    expect(!verdict.ok && verdict.reason).toContain('host CPU: load 9.0/8 CPUs, 2 needed')
  })

  it('places nothing on a host that reports no resources unless the owner set a limit', () => {
    const request = { selector: { kind: 'any' } as const, weight: 'light' as const }
    const silent = host('old', box(15 * GIB), { resources: null }, null)
    expect(placeOnHosts([silent], request).ok).toBe(false)
    expect(placeOnHosts([{ ...silent, maxWorkers: 2 }], request).ok).toBe(true)
  })
})

import { describe, expect, it } from 'vitest'
import { defaultHostSettings, type HostLeaseState } from './host-registry-contract'
import { placeOnHosts, type PlacementCandidate } from './host-placement'
import { parseHostSelector } from './host-selector'

function host(
  environmentId: string,
  leaseState: HostLeaseState | null,
  extra: Partial<PlacementCandidate> = {}
): PlacementCandidate {
  return {
    ...defaultHostSettings(environmentId),
    ...(environmentId === 'local' ? {} : { trust: 'restricted' as const }),
    environmentId,
    name: environmentId,
    facts: null,
    leaseState,
    load: 0,
    identityChangedAt: null,
    probeError: null,
    logins: null,
    ...extra
  }
}

describe('parseHostSelector', () => {
  it('reads names, any, and key=value terms', () => {
    expect(parseHostSelector('box-1')).toEqual({ kind: 'host', name: 'box-1' })
    expect(parseHostSelector('any')).toEqual({ kind: 'any' })
    expect(parseHostSelector('pool=home,os=macos,label=gpu=yes')).toEqual({
      kind: 'match',
      conditions: [
        { kind: 'pool', value: 'home' },
        { kind: 'os', value: 'darwin' },
        { kind: 'label', key: 'gpu', value: 'yes' }
      ]
    })
    expect(() => parseHostSelector('zone=eu')).toThrow(/Unknown selector/)
    expect(() => parseHostSelector('pool=home,box')).toThrow(/key=value/)
    expect(() => parseHostSelector('label=gpu')).toThrow(/key=value/)
  })
})

describe('placeOnHosts', () => {
  const home = { labels: { pool: 'home' } }

  it('places only on live hosts and says why the others were refused', () => {
    const verdict = placeOnHosts(
      [
        host('a', 'suspect', home),
        host('b', 'away', home),
        host('c', 'left', home),
        host('d', 'lost', home)
      ],
      { selector: parseHostSelector('pool=home'), weight: 'heavy' }
    )
    expect(verdict).toMatchObject({
      ok: false,
      reason:
        'No host can take heavy work for --on pool=home: a is suspect; b is away; c is left; d is lost.'
    })
    const live = placeOnHosts([host('a', 'suspect', home), host('e', 'live', home)], {
      selector: parseHostSelector('pool=home'),
      weight: 'heavy'
    })
    expect(live.ok && live.ordered.map((h) => h.name)).toEqual(['e'])
  })

  it('limits hosts by count only where the owner set a limit, else up to the runaway ceiling', () => {
    const request = { selector: { kind: 'any' } as const, weight: 'heavy' as const }
    const server = host('box', 'live', { hostClass: 'server', maxWorkers: null, load: 5 })
    expect(placeOnHosts([server], request).ok).toBe(true)
    const capped = host('box', 'live', { hostClass: 'server', maxWorkers: 5, load: 5 })
    expect(placeOnHosts([capped], request).ok).toBe(false)
    const runaway = host('box', 'live', { hostClass: 'server', maxWorkers: null, load: 64 })
    expect(placeOnHosts([runaway], request).ok).toBe(false)
  })

  it('sends nothing to a host the owner is draining', () => {
    const verdict = placeOnHosts([host('a', 'live', { draining: true })], {
      selector: { kind: 'any' },
      weight: 'light'
    })
    expect(verdict).toMatchObject({ ok: false })
    expect(!verdict.ok && verdict.reason).toContain('a is draining')
  })

  it('lists a pod its pool is closing among the refusals, as a wait for room', () => {
    const verdict = placeOnHosts(
      [
        host('vm', 'live', { maxWorkers: 1, load: 1 }),
        host('pod', 'live', { hostClass: 'ephemeral', maxWorkers: 2, closing: true })
      ],
      { selector: { kind: 'any' }, weight: 'heavy' }
    )
    expect(verdict).toMatchObject({
      ok: false,
      reason:
        'No host can take heavy work for --on any: vm is full (worker limit: 1 of 1 running); pod is an on-demand pod being removed or cleaned.',
      roomOnly: true
    })
  })

  it('never puts heavy work on the coordinator, and prefers other hosts for light work', () => {
    const coordinator = host('local', null)
    expect(placeOnHosts([coordinator], { selector: { kind: 'any' }, weight: 'heavy' }).ok).toBe(
      false
    )
    const light = placeOnHosts([coordinator, host('b', 'live', { load: 0 })], {
      selector: { kind: 'any' },
      weight: 'light'
    })
    expect(light.ok && light.ordered.map((h) => h.name)).toEqual(['b', 'local'])
  })

  it('lets heavy work wait for a full server when --on any also matches the coordinator', () => {
    const request = { selector: { kind: 'any' } as const, weight: 'heavy' as const }
    const full = host('box', 'live', { maxWorkers: 4, load: 4 })
    expect(placeOnHosts([host('local', null), full], request)).toMatchObject({ roomOnly: true })
    expect(placeOnHosts([host('local', null)], request)).toMatchObject({ roomOnly: false })
    const noAgent = placeOnHosts([host('local', null), full], { ...request, agent: 'claude' })
    expect(noAgent).toMatchObject({ roomOnly: false })
  })

  it('skips full, silent and excluded hosts and orders the rest by load', () => {
    const verdict = placeOnHosts(
      [
        host('full', 'live', { maxWorkers: 2, load: 2 }),
        host('silent', null, { probeError: 'timed out' }),
        host('gone', 'live'),
        host('busy', 'live', { load: 3, maxWorkers: 5 }),
        host('idle', 'live', { load: 1 })
      ],
      { selector: { kind: 'any' }, weight: 'heavy', exclude: ['gone'] }
    )
    expect(verdict.ok && verdict.ordered.map((h) => h.name)).toEqual(['idle', 'busy'])
  })

  it('runs an agent only where its CLI and a login of its own are, shared with no other host', () => {
    const facts = {
      os: 'linux',
      appVersion: null,
      machineName: null,
      installationId: null,
      agents: ['claude'],
      observedAt: '2026-11-30T00:00:00Z'
    }
    const login = (key: string) => [{ agent: 'claude', key }]
    const verdict = placeOnHosts(
      [
        host('nocli', 'live', { facts: { ...facts, agents: ['codex'] }, logins: login('n') }),
        host('unknown', 'live', { logins: login('u') }),
        host('nologin', 'live', { facts, logins: [] }),
        host('vmshared', 'live', { facts, logins: login('vm') }),
        host('pair-a', 'live', { facts, logins: login('p') }),
        host('pair-b', 'live', { facts, logins: login('p') }),
        host('own', 'live', { facts, logins: login('o') })
      ],
      {
        selector: { kind: 'any' },
        weight: 'heavy',
        agent: 'claude',
        coordinatorLogins: login('vm')
      }
    )
    expect(verdict.ok && verdict.ordered.map((h) => h.name)).toEqual(['own'])
    const none = placeOnHosts([host('pair-a', 'live', { facts, logins: login('p') })], {
      selector: { kind: 'any' },
      weight: 'heavy',
      agent: 'claude',
      coordinatorLogins: login('p')
    })
    expect(none).toMatchObject({
      ok: false,
      reason:
        'No host can take heavy claude work for --on any: pair-a shares its claude login with local.'
    })
  })

  it('takes no unapproved host, and needs no own login where the gateway lends the account', () => {
    const facts = {
      os: 'linux',
      appVersion: null,
      machineName: null,
      installationId: null,
      agents: ['claude'],
      observedAt: '2026-11-30T00:00:00Z'
    }
    const hosts = [
      host('unapproved', 'live', { facts, logins: [{ agent: 'claude', key: 'u' }], trust: 'none' }),
      host('pod', 'live', { facts, logins: [], trust: 'none', hostClass: 'ephemeral' }),
      host('gateway', 'live', { facts, logins: [] })
    ]
    const request = {
      selector: { kind: 'any' } as const,
      weight: 'heavy' as const,
      agent: 'claude'
    }
    expect(placeOnHosts(hosts, request)).toMatchObject({
      ok: true,
      ordered: [{ name: 'pod' }],
      considered: [
        { name: 'unapproved', refusal: 'is at trust none (not approved for work)' },
        { name: 'pod', refusal: null },
        { name: 'gateway', refusal: 'has no claude login of its own' }
      ]
    })
    const lent = placeOnHosts(hosts, { ...request, gatewayLends: true })
    expect(lent.ok && lent.ordered.map((h) => h.name)).toEqual(['gateway', 'pod'])
  })
})

describe('placeOnHosts with fleet roles and capabilities', () => {
  const any = { selector: parseHostSelector('any'), weight: 'heavy' as const }
  const facts = (computerUse: {
    state: 'ready' | 'unavailable' | 'off'
    reason: string | null
  }) => ({
    os: 'darwin',
    appVersion: null,
    machineName: null,
    installationId: null,
    agents: null,
    computerUse,
    observedAt: '2026-12-03T10:00:00Z'
  })

  it('keeps work off remote hosts and hosts leaving the fleet, not off hosts listed without a role', () => {
    const verdict = placeOnHosts(
      [
        host('mac', 'live', { fleetRole: 'remote' }),
        host('box', 'live', { fleetRole: 'stopping' }),
        host('old', 'live')
      ],
      any
    )
    expect(verdict.ok && verdict.ordered.map((h) => h.environmentId)).toEqual(['old'])
    expect(verdict.considered.map((c) => c.refusal)).toEqual([
      'is a remote host, not a fleet worker (a person makes it one with Use as fleet worker in Fleet, or it joins with a worker join link)',
      'is leaving the fleet',
      null
    ])
  })

  it('places computer-use work only where computer use is offered and ready', () => {
    const verdict = placeOnHosts(
      [
        host('off', 'live', { facts: facts({ state: 'off', reason: null }) }),
        host('locked', 'live', {
          facts: facts({ state: 'unavailable', reason: 'the desktop session is locked' })
        }),
        host('unknown', 'live'),
        host('ready', 'live', {
          fleetRole: 'worker',
          facts: facts({ state: 'ready', reason: null })
        })
      ],
      {
        ...any,
        needs: { profile: 'agent', ramMib: 1, diskMib: 0, cpu: 0, capabilities: ['computer-use'] }
      }
    )
    expect(verdict.ok && verdict.ordered.map((h) => h.environmentId)).toEqual(['ready'])
    expect(verdict.considered.map((c) => c.refusal)).toEqual([
      'does not offer computer use',
      'offers computer use but cannot use it now (the desktop session is locked)',
      'did not say whether it offers computer use',
      null
    ])
  })
})

// A Mac paired with a Windows desktop and, directly, with that desktop's own WSL host saw the host
// twice: once direct and once relayed by the desktop. The relayed copy folds into the direct
// pairing's row by store and process identity (never by name), and its id still resolves to that
// row, so anything opened through the relay keeps routing there.
import { afterEach, describe, expect, it } from 'vitest'
import { buildExecutionHostRegistry } from '../../execution-host/execution-host-registry'
import { toRuntimeExecutionHostId, type ExecutionHostId } from '../../execution-host/execution-host'
import {
  indexExecutionHostsById,
  pickerExecutionHosts
} from '../../execution-host/managed-orcad-execution-host'
import { runtimeEnvironmentStatusFromSnapshot } from '../host-status/runtime-host-status'
import type { RuntimeStatus } from '../session-graph/runtime-session-contracts'
import { relayedWslDirectCopies } from './relayed-wsl-direct-copies'
import { toRelayedWslHostEnvironmentId } from './relayed-wsl-host-id'
import { relayedWslHostsFrom } from './relayed-wsl-host-rows'
import { setRelayedWslHosts } from './relayed-wsl-hosts'
import type { RelayedWslHostView } from './relayed-wsl-host-view'

const WINDOWS = 'env-windows'
const DIRECT = 'env-wsl-direct'
const INSTALLATION = '11111111-2222-4333-8444-555555555555'
const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: WINDOWS,
  hostEnvironmentId: 'wsl:Ubuntu'
})

const view = (overrides: Partial<RelayedWslHostView> = {}): RelayedWslHostView => ({
  environmentId: RELAYED,
  pairedEnvironmentId: WINDOWS,
  pairedName: 'Windows PC',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'ready',
  installationId: INSTALLATION,
  runtimeId: 'rt-wsl',
  ...overrides
})

function verified(
  environmentId: string,
  installationId: string,
  runtimeId: string,
  verification: 'verified' | 'blocked' = 'verified',
  transport: 'ready' | 'disconnected' = 'ready'
) {
  return runtimeEnvironmentStatusFromSnapshot({
    environmentId,
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 1,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the match reads only these fields.
    status: {
      runtimeId,
      capabilities: [],
      hostDescriptor: { installationId }
    } as unknown as RuntimeStatus,
    verification,
    transport
  })
}

// Kept across restarts: the last verified status, with no live link to the direct pairing.
const unreachableDirect = () => verified(DIRECT, INSTALLATION, 'rt-wsl', 'verified', 'disconnected')

const environments = [
  { id: WINDOWS, name: 'Windows PC' },
  { id: DIRECT, name: 'Ubuntu (direct)' }
]
const statuses = (direct = verified(DIRECT, INSTALLATION, 'rt-wsl')) =>
  new Map([
    [WINDOWS, verified(WINDOWS, '99999999-2222-4333-8444-555555555555', 'rt-win')],
    [DIRECT, direct]
  ])

afterEach(() => setRelayedWslHosts([]))

describe('relayedWslDirectCopies', () => {
  it('matches a relayed host to the direct pairing of the same store and process', () => {
    expect(relayedWslDirectCopies([view()], environments, statuses())).toEqual(
      new Map([[RELAYED, DIRECT]])
    )
  })

  it('matches on the store when either route has not named its process', () => {
    const unnamed = view({ runtimeId: undefined })
    expect(relayedWslDirectCopies([unnamed], environments, statuses()).get(RELAYED)).toBe(DIRECT)
  })

  it('keeps two copies of one store apart when they name different processes', () => {
    const other = view({ runtimeId: 'rt-copy' })
    expect(relayedWslDirectCopies([other], environments, statuses()).size).toBe(0)
  })

  it('never matches on a name, nor without the store identity', () => {
    const named = view({ installationId: undefined, label: 'Ubuntu (direct)' })
    expect(relayedWslDirectCopies([named], environments, statuses()).size).toBe(0)
  })

  it('lets a relayed copy show again once the direct pairing is refused', () => {
    const refused = verified(DIRECT, INSTALLATION, 'rt-wsl', 'blocked')
    expect(relayedWslDirectCopies([view()], environments, statuses(refused)).size).toBe(0)
  })

  it('folds nothing while the direct link is down, however recently it verified', () => {
    expect(relayedWslDirectCopies([view()], environments, statuses(unreachableDirect())).size).toBe(
      0
    )
  })

  it('folds nothing when two direct pairings could be the copy', () => {
    const twice = [...environments, { id: 'env-wsl-again', name: 'again' }]
    const both = new Map([
      ...statuses(),
      ['env-wsl-again', verified('env-wsl-again', INSTALLATION, 'rt-wsl')]
    ])
    expect(relayedWslDirectCopies([view()], twice, both).size).toBe(0)
  })
})

describe('a relayed WSL host this client also pairs directly', () => {
  it('reads its identity from the machine’s list', () => {
    const [listed] = relayedWslHostsFrom(
      { id: WINDOWS, name: 'Windows PC' },
      {
        hosts: [
          {
            hostId: 'runtime:wsl:Ubuntu',
            label: 'Ubuntu',
            relay: 'ready',
            installationId: INSTALLATION,
            runtimeId: 'rt-wsl',
            wsl: { distro: 'Ubuntu' }
          }
        ]
      }
    )
    expect(listed).toMatchObject({ installationId: INSTALLATION, runtimeId: 'rt-wsl' })
  })

  it('is one host row, the direct pairing’s, and its relayed id still resolves to that row', () => {
    setRelayedWslHosts([view()])
    const registry = buildExecutionHostRegistry({
      repos: [],
      settings: null,
      runtimeEnvironments: environments,
      runtimeStatusByEnvironmentId: statuses()
    })
    const relayedId = toRuntimeExecutionHostId(RELAYED)
    const directId = toRuntimeExecutionHostId(DIRECT)
    const shown = pickerExecutionHosts(registry).map((host) => host.id)
    expect(shown).toContain(directId)
    expect(shown).not.toContain(relayedId)
    // Projects opened through the relay keep their host id; it resolves to the direct row.
    expect(registry.find((host) => host.id === relayedId)?.mergedIntoHostId).toBe(directId)
    expect(indexExecutionHostsById(registry).get(relayedId)?.id).toBe(directId)
  })

  it('stays its own row when no direct pairing is the same server', () => {
    setRelayedWslHosts([view({ installationId: '22222222-2222-4333-8444-555555555555' })])
    const registry = buildExecutionHostRegistry({
      repos: [],
      settings: null,
      runtimeEnvironments: environments,
      runtimeStatusByEnvironmentId: statuses()
    })
    expect(pickerExecutionHosts(registry).map((host) => host.id)).toContain(
      toRuntimeExecutionHostId(RELAYED)
    )
  })

  it('keeps the relayed row, and its saved default, while only the relay reaches it', () => {
    setRelayedWslHosts([view()])
    const registry = buildExecutionHostRegistry({
      repos: [],
      settings: null,
      runtimeEnvironments: environments,
      runtimeStatusByEnvironmentId: statuses(unreachableDirect())
    })
    const relayedId = toRuntimeExecutionHostId(RELAYED)
    const shown = pickerExecutionHosts(registry).map((host) => host.id)
    expect(shown).toContain(relayedId)
    expect(shown).toContain(toRuntimeExecutionHostId(DIRECT))
    expect(registry.find((host) => host.id === relayedId)?.mergedIntoHostId).toBeUndefined()
    // A default host saved on the relayed id resolves to the working route, not the offline one.
    expect(indexExecutionHostsById(registry).get(relayedId)?.id).toBe(relayedId)
  })

  it('names the one row by the direct pairing’s rename, else by the relayed copy’s', () => {
    setRelayedWslHosts([view()])
    const relayedId = toRuntimeExecutionHostId(RELAYED)
    const directId = toRuntimeExecutionHostId(DIRECT)
    const labelOf = (hostLabelOverrides: Map<ExecutionHostId, string>) =>
      buildExecutionHostRegistry({
        repos: [],
        settings: null,
        runtimeEnvironments: environments,
        runtimeStatusByEnvironmentId: statuses(),
        hostLabelOverrides
      }).find((host) => host.id === directId)?.label
    // The person named this server on the relayed row; the folded row is that server.
    expect(labelOf(new Map([[relayedId, 'Work WSL']]))).toBe('Work WSL')
    expect(
      labelOf(
        new Map([
          [relayedId, 'Work WSL'],
          [directId, 'Ubuntu box']
        ])
      )
    ).toBe('Ubuntu box')
  })
})

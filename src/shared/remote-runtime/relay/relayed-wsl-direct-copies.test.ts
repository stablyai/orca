// A Mac paired with a Windows desktop and, directly, with that desktop's own WSL host saw the host
// twice: once direct and once relayed by the desktop. The relayed copy folds into the direct
// pairing's row by store and process identity (never by name), and its id still resolves to that
// row, so anything opened through the relay keeps routing there.
import { afterEach, describe, expect, it } from 'vitest'
import { buildExecutionHostRegistry } from '../../execution-host/execution-host-registry'
import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import {
  indexExecutionHostsById,
  pickerExecutionHosts
} from '../../execution-host/managed-orcad-execution-host'
import { runtimeEnvironmentStatusFromSnapshot } from '../host-status/runtime-host-status'
import type { RuntimeStatus } from '../session-graph/runtime-session-contracts'
import type { ExecutionHostRegistryEntry } from '../../execution-host/execution-host-registry-entry'
import {
  executionHostRouteId,
  foldRelayedWslDirectCopies,
  relayedWslDirectCopies,
  retainedRelayedWslParentIdentities,
  withoutRelayedWslDirectDuplicateFolderWorkspaces,
  withoutRelayedWslDirectDuplicateWorktrees
} from './relayed-wsl-direct-copies'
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

  it('never folds a relayed host asleep, stopped or unrelayable, so its row keeps its Wake', () => {
    for (const out of [
      view({ idle: true }),
      view({ stopped: true }),
      view({ relay: 'unavailable' }),
      view({ needsUpdate: true })
    ]) {
      expect(relayedWslDirectCopies([out], environments, statuses()).size).toBe(0)
    }
  })

  it('never takes the relaying machine for the copy, even when it reports the same store', () => {
    const machineOnly = new Map([[WINDOWS, verified(WINDOWS, INSTALLATION, 'rt-wsl')]])
    expect(relayedWslDirectCopies([view()], [environments[0]!], machineOnly).size).toBe(0)
  })

  it('folds neither of two relayed hosts that match one direct pairing (a cloned distro)', () => {
    const clone = view({
      environmentId: toRelayedWslHostEnvironmentId({
        pairedEnvironmentId: WINDOWS,
        hostEnvironmentId: 'wsl:Ubuntu-clone'
      }),
      distro: 'Ubuntu-clone',
      runtimeId: undefined
    })
    expect(relayedWslDirectCopies([view(), clone], environments, statuses()).size).toBe(0)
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

  it('keeps the host, without an identity, when the list names an ill-formed one', () => {
    const [listed] = relayedWslHostsFrom(
      { id: WINDOWS, name: 'Windows PC' },
      {
        hosts: [
          {
            hostId: 'runtime:wsl:Ubuntu',
            label: 'Ubuntu',
            relay: 'ready',
            installationId: '',
            runtimeId: 'x'.repeat(300),
            wsl: { distro: 'Ubuntu' }
          }
        ]
      }
    )
    expect(listed?.environmentId).toBe(RELAYED)
    expect(listed).not.toHaveProperty('installationId')
    expect(listed).not.toHaveProperty('runtimeId')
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
    expect(registry.find((host) => host.id === directId)?.aliasHostIds).toContain(relayedId)
    expect(indexExecutionHostsById(registry).get(relayedId)?.id).toBe(directId)
  })

  it('keeps its own id as the route a saved default takes', () => {
    setRelayedWslHosts([view()])
    const registry = buildExecutionHostRegistry({
      repos: [],
      settings: null,
      runtimeEnvironments: environments,
      runtimeStatusByEnvironmentId: statuses()
    })
    const relayedId = toRuntimeExecutionHostId(RELAYED)
    expect(executionHostRouteId(indexExecutionHostsById(registry), relayedId)).toBe(relayedId)
  })

  it('folds into the SSH host row its direct pairing is folded into', () => {
    const sshId = toSshExecutionHostId('wsl-box')
    const directId = toRuntimeExecutionHostId(DIRECT)
    const relayedId = toRuntimeExecutionHostId(RELAYED)
    const entry = (id: ExecutionHostId, extra: Partial<ExecutionHostRegistryEntry> = {}) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fold reads only id and the merge fields.
      ({
        id,
        kind: 'runtime',
        label: id,
        health: 'available',
        ...extra
      }) as ExecutionHostRegistryEntry
    const hosts = new Map<ExecutionHostId, ExecutionHostRegistryEntry>([
      [sshId, entry(sshId, { kind: 'ssh', aliasHostIds: [directId] })],
      [directId, entry(directId, { mergedIntoHostId: sshId })],
      [relayedId, entry(relayedId)]
    ])
    foldRelayedWslDirectCopies(hosts, new Map([[RELAYED, DIRECT]]))
    expect(hosts.get(relayedId)?.mergedIntoHostId).toBe(sshId)
    expect(hosts.get(sshId)?.aliasHostIds).toEqual([directId, relayedId])
    // A saved SSH id still follows its server's row; only relayed WSL ids keep their route.
    expect(executionHostRouteId(indexExecutionHostsById([...hosts.values()]), directId)).toBe(sshId)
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

  it('drops relayed duplicate worktree and folder rows only when the direct twin is present (#78589)', () => {
    const directId = toRuntimeExecutionHostId(DIRECT)
    const relayedId = toRuntimeExecutionHostId(RELAYED)
    const copies = new Map([[RELAYED, DIRECT]])
    const directWt = { id: 'wt-1', hostId: directId }
    const relayedWt = { id: 'wt-1', hostId: relayedId }
    const relayedOnlyWt = { id: 'wt-only', hostId: relayedId }
    const rows = [directWt, relayedWt, relayedOnlyWt]

    expect(withoutRelayedWslDirectDuplicateWorktrees(rows, copies)).toEqual([
      directWt,
      relayedOnlyWt
    ])
    expect(withoutRelayedWslDirectDuplicateWorktrees(rows, new Map())).toBe(rows)
    const onlyRelayed = [relayedWt]
    expect(withoutRelayedWslDirectDuplicateWorktrees(onlyRelayed, copies)).toBe(onlyRelayed)

    const directFolder = { id: 'folder-1', executionHostId: directId }
    const relayedFolder = { id: 'folder-1', executionHostId: relayedId }
    const relayedOnlyFolder = { id: 'folder-only', executionHostId: relayedId }
    const folders = [directFolder, relayedFolder, relayedOnlyFolder]

    expect(withoutRelayedWslDirectDuplicateFolderWorkspaces(folders, copies)).toEqual([
      directFolder,
      relayedOnlyFolder
    ])
    expect(withoutRelayedWslDirectDuplicateFolderWorkspaces([relayedFolder], copies)).toEqual([
      relayedFolder
    ])

    const hiddenChild = { id: 'wt-hidden', hostId: relayedId }
    const retained = retainedRelayedWslParentIdentities(
      [directWt, relayedWt, hiddenChild],
      copies,
      (row) => row.id === 'wt-hidden',
      new Map([[`${relayedId}|wt-hidden`, `${relayedId}|folder:folder-1`]]),
      () => undefined
    )
    expect(withoutRelayedWslDirectDuplicateFolderWorkspaces(folders, copies, retained)).toEqual(
      folders
    )

    const parentMap = new Map([
      ['wt-hidden', 'wt-mid'],
      ['wt-mid', 'wt-1']
    ])
    const midRelayed = { id: 'wt-mid', hostId: relayedId }
    const multiHop = retainedRelayedWslParentIdentities(
      [directWt, relayedWt, midRelayed, hiddenChild],
      copies,
      (row) => row.id === 'wt-hidden',
      undefined,
      (row) => parentMap.get(row.id)
    )
    expect(
      withoutRelayedWslDirectDuplicateWorktrees(
        [directWt, relayedWt, midRelayed, hiddenChild],
        copies,
        multiHop
      )
    ).toEqual([directWt, relayedWt, midRelayed, hiddenChild])
  })
})

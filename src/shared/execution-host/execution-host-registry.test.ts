import { afterEach, describe, expect, it } from 'vitest'
import type { RuntimeStatus } from '../remote-runtime/session-graph/runtime-session-contracts'
import { RUNTIME_PROTOCOL_VERSION } from '../remote-runtime/protocol/protocol-version'
import {
  runtimeEnvironmentStatusFromSnapshot,
  type RuntimeEnvironmentStatus
} from '../remote-runtime/host-status/runtime-host-status'
import { toRelayedWslHostEnvironmentId } from '../remote-runtime/relay/relayed-wsl-host-id'
import { setRelayedWslHosts } from '../remote-runtime/relay/relayed-wsl-hosts'
import type { RelayedWslHostView } from '../remote-runtime/relay/relayed-wsl-host-view'
import type { SshConnectionState } from '../remote-runtime/ssh/ssh-types'
import { toRuntimeExecutionHostId, toSshExecutionHostId } from './execution-host'
import { buildExecutionHostRegistry } from './execution-host-registry'
import type { RuntimeEnvironmentSummary } from './execution-host-registry-entry'
import { pickerExecutionHosts } from './managed-orcad-execution-host'

const MACHINE = 'win-desktop'
const DIRECT = 'wsl-orcad'
const RELAYED = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: MACHINE,
  hostEnvironmentId: 'wsl:Ubuntu'
})
const RELAYED_HOST = toRuntimeExecutionHostId(RELAYED)
const DIRECT_HOST = toRuntimeExecutionHostId(DIRECT)

const verifiedStatus = (_environmentId: string, runtimeId: string): RuntimeStatus =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: host rows read only runtime facts.
  ({ runtimeId, runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION }) as RuntimeStatus

const verified = (environmentId: string, runtimeId: string): RuntimeEnvironmentStatus =>
  runtimeEnvironmentStatusFromSnapshot({
    environmentId,
    pairingRevision: 0,
    sequence: 1,
    checkedAt: 1,
    status: verifiedStatus(environmentId, runtimeId),
    verification: 'verified',
    transport: 'ready'
  })

const unavailable = (environmentId: string, runtimeId: string): RuntimeEnvironmentStatus =>
  runtimeEnvironmentStatusFromSnapshot({
    environmentId,
    pairingRevision: 0,
    sequence: 1,
    checkedAt: 1,
    status: verifiedStatus(environmentId, runtimeId),
    verification: 'unavailable',
    transport: 'disconnected'
  })

const relayedView: RelayedWslHostView = {
  environmentId: RELAYED,
  pairedEnvironmentId: MACHINE,
  pairedName: 'Windows PC',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'ready',
  runtimeId: 'wsl-runtime'
}

const windows: RuntimeEnvironmentSummary = {
  id: MACHINE,
  name: 'Windows PC',
  runtimeId: 'windows-runtime'
}
const wsl: RuntimeEnvironmentSummary = {
  id: DIRECT,
  name: 'Ubuntu',
  runtimeId: 'wsl-runtime'
}

const registry = (
  runtimeStatusByEnvironmentId?: ReadonlyMap<string, RuntimeEnvironmentStatus>,
  runtimeEnvironments: readonly RuntimeEnvironmentSummary[] = [windows, wsl]
) =>
  buildExecutionHostRegistry({
    repos: [],
    settings: null,
    runtimeEnvironments,
    runtimeStatusByEnvironmentId
  })

const hostIds = (
  runtimeStatusByEnvironmentId?: ReadonlyMap<string, RuntimeEnvironmentStatus>,
  runtimeEnvironments: readonly RuntimeEnvironmentSummary[] = [windows, wsl]
) =>
  pickerExecutionHosts(registry(runtimeStatusByEnvironmentId, runtimeEnvironments)).map(
    (host) => host.id
  )

afterEach(() => setRelayedWslHosts([]))

describe('a WSL host relayed through a machine this client also pairs directly', () => {
  it('shows one computer, the direct pairing, and stands for the relayed host id too', () => {
    setRelayedWslHosts([relayedView])
    const hosts = registry(
      new Map([
        [MACHINE, verified(MACHINE, 'windows-runtime')],
        [DIRECT, verified(DIRECT, 'wsl-runtime')],
        [RELAYED, verified(RELAYED, 'wsl-runtime')]
      ])
    )
    expect(hosts.find((host) => host.id === RELAYED_HOST)?.mergedIntoHostId).toBe(DIRECT_HOST)
    expect(hosts.find((host) => host.id === DIRECT_HOST)?.aliasHostIds).toContain(RELAYED_HOST)
    expect(
      hostIds(
        new Map([
          [MACHINE, verified(MACHINE, 'windows-runtime')],
          [DIRECT, verified(DIRECT, 'wsl-runtime')],
          [RELAYED, verified(RELAYED, 'wsl-runtime')]
        ])
      )
    ).toEqual(['local', toRuntimeExecutionHostId(MACHINE), DIRECT_HOST])
  })

  it('merges in a picker that passes no runtime statuses', () => {
    setRelayedWslHosts([relayedView])
    const hosts = registry(undefined)
    expect(hosts.find((host) => host.id === RELAYED_HOST)?.mergedIntoHostId).toBe(DIRECT_HOST)
    expect(hosts.find((host) => host.id === DIRECT_HOST)?.aliasHostIds).toContain(RELAYED_HOST)
    expect(hostIds(undefined)).toEqual(['local', toRuntimeExecutionHostId(MACHINE), DIRECT_HOST])
  })

  it('keeps the relayed host while its direct pairing is not available', () => {
    setRelayedWslHosts([relayedView])
    const statuses = new Map([
      [MACHINE, verified(MACHINE, 'windows-runtime')],
      [DIRECT, unavailable(DIRECT, 'wsl-runtime')],
      [RELAYED, verified(RELAYED, 'wsl-runtime')]
    ])
    const hosts = registry(statuses)
    expect(hosts.find((host) => host.id === RELAYED_HOST)?.mergedIntoHostId).toBeUndefined()
    expect(hosts.find((host) => host.id === DIRECT_HOST)?.aliasHostIds).toBeUndefined()
    expect(hostIds(statuses)).toContain(RELAYED_HOST)
  })

  it('keeps a relayed host whose runtime another direct pairing does not name', () => {
    setRelayedWslHosts([relayedView])
    const hosts = registry(
      new Map([
        [MACHINE, verified(MACHINE, 'windows-runtime')],
        [DIRECT, verified(DIRECT, 'another-runtime')],
        [RELAYED, verified(RELAYED, 'wsl-runtime')]
      ])
    )
    expect(hosts.find((host) => host.id === RELAYED_HOST)?.mergedIntoHostId).toBeUndefined()
    expect(hosts.find((host) => host.id === DIRECT_HOST)?.aliasHostIds).toBeUndefined()
  })

  it('does not pair with a matching status that is not a configured direct environment', () => {
    setRelayedWslHosts([relayedView])
    const statuses = new Map([
      [MACHINE, verified(MACHINE, 'windows-runtime')],
      ['stale-wsl', verified('stale-wsl', 'wsl-runtime')],
      [RELAYED, verified(RELAYED, 'wsl-runtime')]
    ])
    const hosts = registry(statuses, [windows])
    expect(hosts.find((host) => host.id === RELAYED_HOST)?.mergedIntoHostId).toBeUndefined()
    expect(
      hosts.find((host) => host.id === toRuntimeExecutionHostId('stale-wsl'))?.aliasHostIds
    ).toBeUndefined()
  })

  it('does not attach to a direct runtime row already merged into another host', () => {
    setRelayedWslHosts([relayedView])
    const managed: RuntimeEnvironmentSummary = {
      id: DIRECT,
      name: 'Ubuntu',
      runtimeId: 'wsl-runtime',
      orcadDeployment: { kind: 'ssh', sshTargetId: 'box' }
    }
    const sshConnectionStates = new Map<string, SshConnectionState>([
      [
        'box',
        {
          targetId: 'box',
          status: 'connected',
          error: null,
          reconnectAttempt: 0,
          managedServer: { kind: 'relay', reason: 'deferred' }
        }
      ]
    ])
    const hosts = buildExecutionHostRegistry({
      repos: [],
      settings: null,
      runtimeEnvironments: [managed],
      sshTargetLabels: new Map([['box', 'Box']]),
      sshConnectionStates,
      runtimeStatusByEnvironmentId: new Map([[DIRECT, verified(DIRECT, 'wsl-runtime')]])
    })
    expect(hosts.find((host) => host.id === DIRECT_HOST)?.mergedIntoHostId).toBe(
      toSshExecutionHostId('box')
    )
    expect(hosts.find((host) => host.id === RELAYED_HOST)?.mergedIntoHostId).toBeUndefined()
  })
})

describe('an SSH host and the managed server it reaches', () => {
  it('still merge into one picker row', () => {
    const hosts = buildExecutionHostRegistry({
      repos: [],
      settings: null,
      runtimeEnvironments: [
        { id: 'managed', name: 'Box', orcadDeployment: { kind: 'ssh', sshTargetId: 'box' } }
      ],
      sshTargetLabels: new Map([['box', 'Box']]),
      runtimeStatusByEnvironmentId: new Map([['managed', verified('managed', 'box-runtime')]])
    })
    expect(hosts.find((host) => host.id === toSshExecutionHostId('box'))?.mergedIntoHostId).toBe(
      toRuntimeExecutionHostId('managed')
    )
    expect(
      hosts.find((host) => host.id === toRuntimeExecutionHostId('managed'))?.aliasHostIds
    ).toContain(toSshExecutionHostId('box'))
  })
})

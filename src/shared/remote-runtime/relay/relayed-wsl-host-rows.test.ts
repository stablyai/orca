import { describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../execution-host/execution-host'
import { relayedWslHostsFrom } from './relayed-wsl-host-rows'
import { annotateRelayedWslHosts, setRelayedWslHosts } from './relayed-wsl-hosts'
import type { ExecutionHostRegistryEntry } from '../../execution-host/execution-host-registry-entry'

describe('relayedWslHostsFrom', () => {
  const payload = {
    hosts: [
      {
        hostId: 'runtime:wsl:Ubuntu',
        label: 'Ubuntu',
        relay: 'ready',
        installationId: 'inst-wsl',
        runtimeId: 'rt-wsl',
        wsl: { distro: 'Ubuntu' }
      },
      {
        hostId: 'runtime:env-mac',
        label: 'mac-studio',
        relay: 'ready',
        installationId: 'inst-mac',
        runtimeId: 'rt-mac'
      },
      {
        hostId: 'runtime:env-self',
        label: 'orca-ha',
        relay: 'ready',
        installationId: 'inst-ha',
        runtimeId: 'rt-ha'
      },
      {
        hostId: 'runtime:env-own',
        label: 'local-desktop',
        relay: 'ready',
        installationId: 'inst-local',
        runtimeId: 'rt-local'
      }
    ]
  }

  it('keeps only WSL rows by default (for CLI --include-wsl)', () => {
    const rows = relayedWslHostsFrom({ id: 'env-ha', name: 'orca-ha', runtimeId: 'rt-ha' }, payload)
    expect(rows.map((r) => [r.label, r.distro, r.pairedServer])).toEqual([
      ['Ubuntu', 'Ubuntu', undefined]
    ])
  })

  it('includes non-WSL paired servers when opted in and drops self/own loops', () => {
    const rows = relayedWslHostsFrom(
      { id: 'env-ha', name: 'orca-ha', runtimeId: 'rt-ha' },
      payload,
      { includePairedServers: true, ownInstallationId: 'inst-local' }
    )
    expect(
      rows.map((r) => [r.environmentId, r.label, r.distro, r.pairedServer, r.runtimeId])
    ).toEqual([
      ['relayed-wsl:env-ha:wsl%3AUbuntu', 'Ubuntu', 'Ubuntu', undefined, 'rt-wsl'],
      ['relayed-wsl:env-ha:env-mac', 'mac-studio', '', true, 'rt-mac']
    ])

    setRelayedWslHosts(rows, ['env-ha'])
    const macHostId = toRuntimeExecutionHostId('relayed-wsl:env-ha:env-mac')
    const haHostId = toRuntimeExecutionHostId('env-ha')
    const hosts = new Map<ReturnType<typeof toRuntimeExecutionHostId>, ExecutionHostRegistryEntry>([
      [
        haHostId,
        {
          id: haHostId,
          label: 'orca-ha',
          detail: 'Host',
          kind: 'runtime',
          health: 'available',
          environmentId: 'env-ha'
        } as ExecutionHostRegistryEntry
      ],
      [
        macHostId,
        {
          id: macHostId,
          label: macHostId,
          detail: 'Host',
          kind: 'runtime',
          health: 'connecting',
          environmentId: 'relayed-wsl:env-ha:env-mac'
        } as ExecutionHostRegistryEntry
      ]
    ])
    annotateRelayedWslHosts(hosts)
    expect(hosts.get(macHostId)?.label).toBe('mac-studio')
    expect(hosts.get(macHostId)?.detail).toBe('orca-ha')
    expect(hosts.get(macHostId)?.health).toBe('available')
    setRelayedWslHosts([], [])
  })
})

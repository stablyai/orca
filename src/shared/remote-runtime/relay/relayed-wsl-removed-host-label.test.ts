import { afterEach, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../execution-host/execution-host'
import { buildExecutionHostRegistry } from '../../execution-host/execution-host-registry'
import { setRelayedWslHosts } from './relayed-wsl-hosts'

afterEach(() => setRelayedWslHosts([]))

it('names a host its machine removed by distro and machine, and stops calling it connecting', () => {
  const hostId = toRuntimeExecutionHostId('relayed-wsl:win:wsl%3Aubuntu')
  const label = () => {
    const host = buildExecutionHostRegistry({
      repos: [{ executionHostId: hostId }],
      settings: null,
      runtimeEnvironments: [{ id: 'win', name: 'Desk PC' }]
    }).find((entry) => entry.id === hostId)
    return [host?.label, host?.health]
  }
  // Its machine hasn't answered a list yet: it may still come.
  expect(label()).toEqual(['ubuntu on Desk PC', 'connecting'])
  setRelayedWslHosts([], ['win'])
  expect(label()).toEqual(['ubuntu on Desk PC', 'disconnected'])
})

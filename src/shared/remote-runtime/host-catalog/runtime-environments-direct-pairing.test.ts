import { describe, expect, it } from 'vitest'
import { isDirectUserPairedRuntimeEnvironment } from './runtime-environments'

type Host = Parameters<typeof isDirectUserPairedRuntimeEnvironment>[0]

function host(endpoint: string, fields: Partial<Host> = {}): Host {
  return {
    endpoints: [{ id: 'e1', kind: 'websocket', label: 'WebSocket', endpoint }],
    preferredEndpointId: 'e1',
    ...fields
  } as Host
}

describe('which refused hosts a new access link repairs', () => {
  it('is only a user-paired host reached directly', () => {
    expect(isDirectUserPairedRuntimeEnvironment(host('ws://192.0.2.10:6768'))).toBe(true)
    // Relay, Orca-managed (SSH or WSL) and Orca-created VMs keep their own recovery and Retry.
    expect(isDirectUserPairedRuntimeEnvironment(host(`orca-relay:${'H'.repeat(16)}`))).toBe(false)
    expect(
      isDirectUserPairedRuntimeEnvironment(
        host('ws://127.0.0.1:6768', { orcadDeployment: { kind: 'ssh' } as Host['orcadDeployment'] })
      )
    ).toBe(false)
    expect(
      isDirectUserPairedRuntimeEnvironment(
        host('ws://127.0.0.1:6768', { orcadDeployment: { kind: 'wsl' } as Host['orcadDeployment'] })
      )
    ).toBe(false)
    expect(
      isDirectUserPairedRuntimeEnvironment(host('ws://10.0.0.5:6768', { source: 'ephemeral-vm' }))
    ).toBe(false)
  })
})

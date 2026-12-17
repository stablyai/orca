import { describe, expect, it } from 'vitest'
import { isDirectUserPairedRuntimeEnvironment } from './runtime-environments'
import type { RuntimeEnvironmentSource } from './runtime-environment-schemas'

function host(endpoint: string, source: RuntimeEnvironmentSource = 'manual') {
  return {
    source,
    endpoints: [{ id: 'e1', kind: 'websocket' as const, label: 'WebSocket', endpoint }],
    preferredEndpointId: 'e1',
    topodDeployment: undefined
  }
}

describe('which refused hosts a new access link repairs', () => {
  it('is only a user-paired host reached directly', () => {
    expect(isDirectUserPairedRuntimeEnvironment(host('ws://192.0.2.10:6768'))).toBe(true)
    // A user-added Relay host and a Topo-created VM keep their own recovery and Retry.
    expect(isDirectUserPairedRuntimeEnvironment(host(`topo-relay:${'H'.repeat(16)}`))).toBe(false)
    expect(isDirectUserPairedRuntimeEnvironment(host('ws://10.0.0.5:6768', 'ephemeral-vm'))).toBe(
      false
    )
  })
})

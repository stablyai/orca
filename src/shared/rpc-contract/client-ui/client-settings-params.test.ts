import { describe, expect, it } from 'vitest'
import { SettingsUpdate } from './client-settings-params'

describe('SettingsUpdate', () => {
  // A headless coordinator has no Settings window; this RPC is its only way to turn the fleet on.
  it('accepts the worker fleet and Fleet page switches', () => {
    expect(
      SettingsUpdate.parse({ experimentalWorkerFleet: true, experimentalFleetDashboard: false })
    ).toEqual({ experimentalWorkerFleet: true, experimentalFleetDashboard: false })
  })
})

import { expect, it, vi } from 'vitest'
import {
  MOBILE_RELAY_HOST_ROWS_SERVER_DELTA_RUNTIME_CAPABILITY,
  MOBILE_RELAY_HOST_ROWS_TOO_LARGE_RUNTIME_CAPABILITY,
  MOBILE_RELAY_RUNTIME_CAPABILITIES
} from './mobile-desktop-relay-contract'

vi.mock('../../sidebar-list/feed/sidebar-inputs-switch', () => ({
  ORCA_SIDEBAR_INPUTS_IS_MAIN: true
}))

it('claims neither server row deltas nor too-large marks where main owns paired-server rows', () => {
  expect(MOBILE_RELAY_RUNTIME_CAPABILITIES).not.toContain(
    MOBILE_RELAY_HOST_ROWS_SERVER_DELTA_RUNTIME_CAPABILITY
  )
  expect(MOBILE_RELAY_RUNTIME_CAPABILITIES).not.toContain(
    MOBILE_RELAY_HOST_ROWS_TOO_LARGE_RUNTIME_CAPABILITY
  )
})

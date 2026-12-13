import { describe, expect, it } from 'vitest'
import {
  BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY,
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY
} from '../runtime/browser-runtime-capabilities'
import {
  BROWSER_CLIENT_HOSTING_RUNTIME_CAPABILITIES,
  expectsBrowserClientHosting
} from './browser-client-hosting-eligibility'
import { toRelayedWslHostEnvironmentId } from '../../remote-runtime/relay/relayed-wsl-host-id'

const CAPABLE = [
  ...BROWSER_CLIENT_HOSTING_RUNTIME_CAPABILITIES,
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY
]

describe('expectsBrowserClientHosting', () => {
  it("lets a person's 'client' move override the setting, never the server's capabilities or a phone", () => {
    const serverSetting = { enabled: false, deviceScope: 'desktop', capabilities: CAPABLE }
    expect(expectsBrowserClientHosting({ ...serverSetting, preference: 'auto' })).toBe(false)
    expect(expectsBrowserClientHosting({ ...serverSetting, preference: 'client' })).toBe(true)
    expect(
      expectsBrowserClientHosting({
        ...serverSetting,
        preference: 'client',
        capabilities: CAPABLE.filter(
          (capability) => capability !== BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY
        )
      })
    ).toBe(false)
    expect(
      expectsBrowserClientHosting({ ...serverSetting, preference: 'client', deviceScope: 'mobile' })
    ).toBe(false)
  })

  it("never expects this client to host a paired machine's WSL host pages, even when moved here", () => {
    const capable = { enabled: true, deviceScope: 'desktop', capabilities: CAPABLE }
    const environmentId = toRelayedWslHostEnvironmentId({
      pairedEnvironmentId: 'windows-machine',
      hostEnvironmentId: 'wsl:Ubuntu'
    })
    expect(expectsBrowserClientHosting({ ...capable, environmentId, preference: 'client' })).toBe(
      false
    )
    expect(
      expectsBrowserClientHosting({ ...capable, environmentId: 'server', preference: 'client' })
    ).toBe(true)
  })
})

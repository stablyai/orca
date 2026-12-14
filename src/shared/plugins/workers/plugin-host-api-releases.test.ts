import { expect, it } from 'vitest'
import { PLUGIN_HOST_API_MINOR } from './plugin-host-api'
import { PLUGIN_HOST_API_MINOR_SINCE } from './plugin-host-api-releases'

it('covers every host API minor with a numeric Orca release', () => {
  expect(PLUGIN_HOST_API_MINOR_SINCE.length).toBeGreaterThan(PLUGIN_HOST_API_MINOR)
  for (const release of PLUGIN_HOST_API_MINOR_SINCE) {
    expect(release).toMatch(/^\d+\.\d+\.\d+$/)
  }
})

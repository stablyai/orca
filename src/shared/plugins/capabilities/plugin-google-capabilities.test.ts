import { expect, it } from 'vitest'
import { canonicalizeCapability, pluginCapabilitySchema } from './plugin-capabilities'
import { fingerprintPluginConsent } from '../approval/plugin-consent-fingerprint'

const manifest = (capabilities: unknown[]) => ({
  capabilities: capabilities.map((value) => pluginCapabilitySchema.parse(value)),
  main: 'index.js',
  execution: 'trusted-worker' as const
})

it('binds Google scopes to consent without treating reordered duplicates as new access', () => {
  const one = manifest([
    {
      kind: 'google:calendar:read',
      scope: {
        accounts: ['b@example.com', 'a@example.com', 'a@example.com'],
        calendarIds: ['z', 'a']
      }
    }
  ])
  const same = manifest([
    {
      kind: 'google:calendar:read',
      scope: { accounts: ['a@example.com', 'b@example.com'], calendarIds: ['a', 'z'] }
    }
  ])
  const wider = manifest([
    {
      kind: 'google:calendar:read',
      scope: { accounts: ['a@example.com', 'b@example.com', 'c@example.com'] }
    }
  ])

  expect(canonicalizeCapability(one.capabilities[0]!)).toBe(
    canonicalizeCapability(same.capabilities[0]!)
  )
  expect(fingerprintPluginConsent(one)).toBe(fingerprintPluginConsent(same))
  expect(fingerprintPluginConsent(wider)).not.toBe(fingerprintPluginConsent(one))
})
